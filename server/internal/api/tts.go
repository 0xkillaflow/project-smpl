package api

// Озвучка слов (text-to-speech). Синтез идёт на сервере: контейнер Kokoro-FastAPI
// (Kokoro-82M v1.0) за Go-шлюзом с постоянным кэшем — см. internal/tts. Здесь — настройки,
// которые админ выбирает в «Админка → Игры → Озвучка», выдача клипов ученикам и
// предозвучка словаря. Отдельный ключ в settings (а не поле в "games"), потому что
// озвучка пригодится и вне игр.

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"inkling/server/internal/tts"
)

type ttsSettings struct {
	// kokoro — нейросеть на сервере; browser — встроенный синтез речи ОС (Web Speech API):
	// запасной вариант, качество и набор голосов зависят от устройства ученика.
	Engine string `json:"engine"`
	// Пул голосов: каждому слову достаётся случайный голос из пула, чтобы ухо
	// привыкало к разным дикторам и акцентам.
	Voices []string `json:"voices"`
	// Смешивание голосов (как "af_bella,af_sarah" в Python-версии Kokoro):
	// стиль голоса из пула смешивается со стилем MixVoice в доле MixRatio.
	MixVoice string  `json:"mixVoice"`
	MixRatio float64 `json:"mixRatio"`
	// Скорость речи Kokoro (параметр speed модели), 0.5–2.
	Speed float64 `json:"speed"`
	// Скорость повторного проигрывания (пробел): медленнее — легче расслышать.
	RepeatSpeed float64 `json:"repeatSpeed"`
	// Громкость голоса относительно игровых звуков, 0.2–2.
	Volume float64 `json:"volume"`
}

var defaultTTS = ttsSettings{
	Engine: "kokoro", Voices: []string{"af_heart"}, MixVoice: "", MixRatio: 0.5,
	Speed: 1, RepeatSpeed: 0.8, Volume: 1,
}

// normalized. Поля device/dtype из прошлой версии (модель в браузере) в сохранённом JSON
// просто игнорируются при разборе — миграция не нужна.
func (t ttsSettings) normalized() ttsSettings {
	if t.Engine != "browser" {
		t.Engine = "kokoro"
	}
	voices := []string{}
	for _, v := range t.Voices {
		if tts.IsVoice(v) && !slices.Contains(voices, v) {
			voices = append(voices, v)
		}
	}
	if len(voices) == 0 {
		voices = defaultTTS.Voices
	}
	t.Voices = voices
	if !tts.IsVoice(t.MixVoice) {
		t.MixVoice = ""
	}
	t.MixRatio = clamp(t.MixRatio, tts.MinRatio, tts.MaxRatio, defaultTTS.MixRatio)
	t.Speed = clamp(t.Speed, tts.MinSpeed, tts.MaxSpeed, 1)
	t.RepeatSpeed = clamp(t.RepeatSpeed, tts.MinSpeed, tts.MaxSpeed, defaultTTS.RepeatSpeed)
	t.Volume = clamp(t.Volume, 0.2, 2, 1)
	return t
}

// clamp: вне диапазона (и нулевое значение из старой/пустой записи) → значение по умолчанию.
func clamp(v, lo, hi, def float64) float64 {
	if v < lo || v > hi {
		return def
	}
	return v
}

func (s *Server) ttsSettings(ctx context.Context) ttsSettings {
	st := defaultTTS
	if v, ok, _ := s.getSetting(ctx, "tts"); ok {
		_ = json.Unmarshal([]byte(v), &st)
	}
	return st.normalized()
}

// ttsEngine — версия движка для адресов клипов (часть кэш-ключа браузера).
func (s *Server) ttsEngine() string {
	if s.tts == nil {
		return ""
	}
	return s.tts.Engine()
}

func (s *Server) handleAdminGetTTS(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.ttsSettings(r.Context()))
}

func (s *Server) handleAdminPutTTS(w http.ResponseWriter, r *http.Request) {
	var in ttsSettings
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	in = in.normalized()
	b, _ := json.Marshal(in)
	if err := s.setSetting(r.Context(), "tts", string(b)); err != nil {
		s.fail(w, err)
		return
	}
	// Новые голоса или скорость — новые клипы: пусть сервер озвучит словарь заранее,
	// а не на первом ученике. Уже озвученное (в т. ч. прежними настройками) остаётся в кэше.
	s.StartPrewarm(context.WithoutCancel(r.Context()))
	writeJSON(w, 200, in)
}

// ---- клипы -------------------------------------------------------------------

// GET /api/tts?text=apple&voice=af_heart&mix=af_bella&ratio=0.3&speed=1&e=<версия движка>
//
// Отдаёт mp3. Готовый клип — с диска, новый синтезируется один раз и ложится в кэш.
// Нужен вход: иначе любой мог бы загрузить процессор сервера синтезом своих текстов.
func (s *Server) handleTTS(w http.ResponseWriter, r *http.Request) {
	if s.tts == nil {
		writeErr(w, http.StatusServiceUnavailable, "Озвучка на сервере не настроена")
		return
	}
	p, err := tts.ParseQuery(r.URL.Query())
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	path, err := s.tts.Clip(r.Context(), p)
	if err != nil {
		switch {
		case errors.Is(err, context.Canceled):
			return // ученик ушёл со страницы; клип всё равно доделается в кэш
		case errors.Is(err, tts.ErrUnavailable):
			writeErr(w, http.StatusServiceUnavailable, "Сервер озвучки недоступен")
		case errors.Is(err, context.DeadlineExceeded):
			writeErr(w, http.StatusGatewayTimeout, "Сервер озвучки не успел озвучить слово")
		default:
			slog.Warn("tts: не озвучилось", "text", p.Text, "voice", p.VoiceSpec(), "err", err)
			writeErr(w, http.StatusBadGateway, err.Error())
		}
		return
	}
	// Адрес содержит все параметры клипа и версию движка (e), поэтому ответ по нему не
	// меняется никогда — браузер хранит его у себя и больше не спрашивает. Если клиент
	// пришёл со старой версией (движок обновили, пока была открыта страница), кэшировать
	// нельзя: под старым адресом навсегда остался бы новый звук.
	if e := r.URL.Query().Get("e"); e != "" && e == s.tts.Engine() {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}
	w.Header().Set("Content-Type", "audio/mpeg") // в встроенной таблице MIME Go нет .mp3
	if !serveFile(w, r, path) {
		writeErr(w, http.StatusInternalServerError, "Клип пропал из кэша")
	}
}

// ---- админка: состояние, кэш, предозвучка -----------------------------------------

func (s *Server) handleAdminTTSStatus(w http.ResponseWriter, r *http.Request) {
	if s.tts == nil {
		writeErr(w, http.StatusServiceUnavailable, "Озвучка на сервере не настроена")
		return
	}
	writeJSON(w, 200, s.tts.Status(r.Context()))
}

// DELETE /api/admin/tts/cache/stale — клипы прежних версий движка. Текущие не трогаем никогда:
// синтез стоит времени, а звук от повторного синтеза не изменится.
func (s *Server) handleAdminRemoveStaleTTS(w http.ResponseWriter, r *http.Request) {
	if s.tts == nil {
		writeErr(w, http.StatusServiceUnavailable, "Озвучка на сервере не настроена")
		return
	}
	if err := s.tts.RemoveStale(); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, 200, s.tts.Status(r.Context()))
}

// StartPrewarm (пере)запускает фоновую озвучку словаря игр под текущие настройки:
// каждое слово × каждый голос пула × обычная скорость и скорость повтора.
// Порядок — от A1 к B2: чаще играют на простых уровнях, их и озвучиваем первыми.
func (s *Server) StartPrewarm(ctx context.Context) {
	if s.tts == nil {
		return
	}
	set := s.ttsSettings(ctx)
	if set.Engine != "kokoro" {
		s.tts.Prewarm(nil) // голос браузера — серверу озвучивать нечего
		return
	}
	// Слова, которые выдаёт игра на набор (см. handleGameWords): включённые, без аббревиатур.
	rows, err := s.db.Query(ctx, `SELECT en FROM words WHERE is_enabled AND en !~ '`+abbrevRe+`'
		ORDER BY array_position(ARRAY['A1','A2','B1','B2'], level), id`)
	if err != nil {
		slog.Warn("tts: предозвучка — не прочитал словарь", "err", err)
		return
	}
	words := []string{"hello"} // «hello» — проверка озвучки при открытии игры и кнопка «Проверить голос»
	for rows.Next() {
		var en string
		if rows.Scan(&en) == nil {
			words = append(words, en)
		}
	}
	rows.Close()
	if rows.Err() != nil {
		slog.Warn("tts: предозвучка — не прочитал словарь", "err", rows.Err())
		return
	}
	speeds := []float64{set.Speed}
	if set.RepeatSpeed != set.Speed {
		speeds = append(speeds, set.RepeatSpeed)
	}
	items := make([]tts.Params, 0, len(words)*len(set.Voices)*len(speeds))
	seen := map[string]bool{}
	for _, w := range words {
		for _, v := range set.Voices {
			for _, sp := range speeds {
				p, err := tts.NewParams(w, v, set.MixVoice, set.MixRatio, sp)
				if err != nil || seen[p.Key()] { // слово, которое не озвучить (например, кириллица в базе), пропускаем
					continue
				}
				seen[p.Key()] = true
				items = append(items, p)
			}
		}
	}
	s.tts.Prewarm(items)
}
