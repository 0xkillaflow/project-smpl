package api

// Игры — отдельный раздел (меню «Игры»). В отличие от тем, у игры нет
// проверки на сервере: распознавание речи (Whisper) и сопоставление ответов идут
// в браузере, а сервер выдаёт слова и их озвучку (Kokoro, см. tts.go), хранит
// настройки, партии и события по словам, из которых строится статистика и подбор слов.

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type gameInfo struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	Emoji    string `json:"emoji"`
	Hint     string `json:"hint"`
	// Игра на набор слова с клавиатуры (а не на произношение): аббревиатуры
	// вроде TV, CD, IT ей не подходят — их не «напечатать по слуху».
	typing bool
}

// Реестр игр. Новая игра = запись здесь + компонент в ui/src/app/games.
// Хранилище партий/событий и статистика общие для всех игр.
var games = []gameInfo{
	{
		Key: "word-blaster", Title: "Словобой", Emoji: "🚀",
		Subtitle: "Назови слово по-английски — кораблик выстрелит",
		Hint:     "Сверху падают слова на русском. Скажи любое из них по-английски вслух — кораблик собьёт его. Не успел — минус жизнь.",
	},
	{
		Key: "star-dictation", Title: "Звёздный диктант", Emoji: "☄️",
		Subtitle: "Услышь слово и напечатай — корабль стреляет буквами",
		Hint: "Навстречу летят астероиды-слова, видна только первая буква. Слушай и печатай слово целиком — " +
			"каждая буква летит снарядом. Не успел — астероид врежется в корабль.",
		typing: true,
	},
}

// Аббревиатуры (TV, CD, IT): в играх на набор их не выдаём, см. gameInfo.typing.
const abbrevRe = `^[A-Z]{2,}$`

func gameByKey(k string) (gameInfo, bool) {
	for _, g := range games {
		if g.Key == k {
			return g, true
		}
	}
	return gameInfo{}, false
}

// ---- настройки (админка → Игры) ---------------------------------------------

type gameSettings struct {
	Lives int `json:"lives"` // жизней на партию
	// Модель Whisper для распознавания в браузере: tiny.en / base.en / small.en.
	// Больше — точнее, но дольше скачивается и медленнее распознаёт.
	ASRModel string `json:"asrModel"`
	// Множитель скорости падения (1 — норма). Позволяет подстроить игру под группу.
	Speed float64 `json:"speed"`
	// Насколько строго сравнивать распознанное со словом: strict — только точное
	// совпадение, normal — допускаем 1 опечатку распознавания, lenient — 2.
	Tolerance string `json:"tolerance"`
}

var defaultGameSettings = gameSettings{Lives: 3, ASRModel: "base.en", Speed: 1, Tolerance: "normal"}

var asrModels = map[string]bool{"tiny.en": true, "base.en": true, "small.en": true}

func (s *Server) gameSettings(ctx context.Context) gameSettings {
	st := defaultGameSettings
	if v, ok, _ := s.getSetting(ctx, "games"); ok {
		_ = json.Unmarshal([]byte(v), &st)
	}
	return st.normalized()
}

func (g gameSettings) normalized() gameSettings {
	g.Lives = min(max(g.Lives, 1), 9)
	if !asrModels[g.ASRModel] {
		g.ASRModel = defaultGameSettings.ASRModel
	}
	if g.Speed < 0.5 || g.Speed > 2 {
		g.Speed = 1
	}
	switch g.Tolerance {
	case "strict", "normal", "lenient":
	default:
		g.Tolerance = "normal"
	}
	return g
}

func (s *Server) handleAdminGetGameSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.gameSettings(r.Context()))
}

func (s *Server) handleAdminPutGameSettings(w http.ResponseWriter, r *http.Request) {
	var in gameSettings
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	in = in.normalized()
	b, _ := json.Marshal(in)
	if err := s.setSetting(r.Context(), "games", string(b)); err != nil {
		s.fail(w, err)
		return
	}
	// Другая модель распознавания — пусть сервер скачает её заранее (см. models.go).
	go s.prefetchWhisper(context.WithoutCancel(r.Context()), in.ASRModel)
	writeJSON(w, 200, in)
}

// ---- список игр и карточка игры --------------------------------------------

type gameSummary struct {
	gameInfo
	Plays  int        `json:"plays"`
	Best   int        `json:"best"`
	Hits   int        `json:"hits"`
	LastAt *time.Time `json:"lastAt"`
}

func (s *Server) gameSummaries(ctx context.Context, uid int64) ([]gameSummary, error) {
	out := make([]gameSummary, 0, len(games))
	for _, g := range games {
		x := gameSummary{gameInfo: g}
		if err := s.db.QueryRow(ctx, `SELECT count(*), coalesce(max(score),0), coalesce(sum(hits),0), max(started_at)
			FROM game_sessions WHERE user_id=$1 AND game=$2`, uid, g.Key).Scan(&x.Plays, &x.Best, &x.Hits, &x.LastAt); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, nil
}

func (s *Server) handleGames(w http.ResponseWriter, r *http.Request) {
	list, err := s.gameSummaries(r.Context(), me(r).UserID)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, list)
}

func (s *Server) handleGame(w http.ResponseWriter, r *http.Request) {
	g, ok := gameByKey(r.PathValue("key"))
	if !ok {
		writeErr(w, 404, "Игра не найдена")
		return
	}
	ctx := r.Context()
	var withPictures, total int
	_ = s.db.QueryRow(ctx, `SELECT count(*) FILTER (WHERE picture<>''), count(*) FROM words
		WHERE is_enabled AND NOT ($1 AND en ~ '`+abbrevRe+`')`, g.typing).Scan(&withPictures, &total)
	writeJSON(w, 200, map[string]any{
		"game": g, "settings": s.gameSettings(ctx), "tts": s.ttsSettings(ctx), "ttsEngine": s.ttsEngine(),
		"words": map[string]int{"withPictures": withPictures, "total": total},
	})
}

// ---- выдача слов ------------------------------------------------------------

type gameWord struct {
	ID      int64    `json:"id"`
	EN      string   `json:"en"`
	RU      string   `json:"ru"`
	Level   string   `json:"level"`
	POS     string   `json:"pos"`
	Picture string   `json:"picture"`
	Accept  []string `json:"accept"`
	// Только варианты написания из админки (grey/gray): в диктанте слово набирают
	// по звуку, и синонимы с тем же переводом из accept там засчитывать нельзя.
	Alts []string `json:"alts"`
}

var levelRe = regexp.MustCompile(`^(A1|A2|B1|B2)$`)

// GET /api/games/{key}/words?set=pictures|all&levels=A1,A2&exclude=1,2,3&limit=40
//
// Слова выдаются пачкой; клиент дозапрашивает, когда пачка кончается, и передаёт
// exclude — уже показанные в этой партии, чтобы они не повторялись подряд.
func (s *Server) handleGameWords(w http.ResponseWriter, r *http.Request) {
	g, ok := gameByKey(r.PathValue("key"))
	if !ok {
		writeErr(w, 404, "Игра не найдена")
		return
	}
	q := r.URL.Query()
	onlyPictures := q.Get("set") != "all"
	levels := []string{}
	for _, l := range strings.Split(strings.ToUpper(q.Get("levels")), ",") {
		if levelRe.MatchString(l) {
			levels = append(levels, l)
		}
	}
	exclude := []int64{}
	for _, x := range strings.Split(q.Get("exclude"), ",") {
		if id, err := strconv.ParseInt(x, 10, 64); err == nil {
			exclude = append(exclude, id)
		}
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	limit = min(max(limit, 5), 80)

	// Взвешенный случайный выбор (Efraimidis–Spirakis: ORDER BY -ln(u)/w).
	// Вес = (1 + 2·доля промахов) / (1 + отставание)², где отставание — насколько
	// чаще слово уже встречалось, чем самое редкое в выборке. Так новые и
	// упущенные слова выпадают чаще, а база прокручивается целиком.
	// accept — все англ. варианты: alts + слова с тем же переводом (большой → big/large).
	// История берётся только по этой игре: назвать слово вслух и написать его
	// на слух — разные навыки, и успехи в одной игре не должны прятать слово в другой.
	rows, err := s.db.Query(r.Context(), `
		WITH hist AS (
			SELECT e.word_id, count(*) n, count(*) FILTER (WHERE NOT e.hit) miss
			FROM game_events e JOIN game_sessions gs ON gs.id=e.session_id
			WHERE e.user_id=$1 AND gs.game=$6 GROUP BY e.word_id
		), pool AS (
			SELECT w.id, w.en, w.ru, w.level, w.pos, w.picture, w.alts,
			       coalesce(h.n,0) n, coalesce(h.miss,0) miss
			FROM words w LEFT JOIN hist h ON h.word_id=w.id
			WHERE w.is_enabled AND (NOT $2 OR w.picture<>'')
			  AND (cardinality($3::text[])=0 OR w.level = ANY($3::text[]))
			  AND NOT (w.id = ANY($4::bigint[]))
			  AND NOT ($7 AND w.en ~ '`+abbrevRe+`')
		)
		SELECT p.id, p.en, p.ru, p.level, p.pos, p.picture, p.alts,
		       ARRAY(SELECT DISTINCT a FROM (
		           SELECT unnest(p.alts) a
		           UNION SELECT o.en FROM words o WHERE o.is_enabled AND lower(o.ru)=lower(p.ru)
		       ) x)
		FROM pool p
		ORDER BY -ln(1 - random()) / ((1 + 2.0*p.miss/greatest(p.n,1)) / power(1 + p.n - (SELECT min(n) FROM pool), 2))
		LIMIT $5`, me(r).UserID, onlyPictures, levels, exclude, limit, g.Key, g.typing)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	out := []gameWord{}
	for rows.Next() {
		var x gameWord
		if err := rows.Scan(&x.ID, &x.EN, &x.RU, &x.Level, &x.POS, &x.Picture, &x.Alts, &x.Accept); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}

// ---- сохранение партии ------------------------------------------------------

type gameEventIn struct {
	WordID     int64  `json:"wordId"`
	Hit        bool   `json:"hit"`
	ReactionMs int    `json:"reactionMs"`
	Heard      string `json:"heard"`
	At         int64  `json:"at"` // unix ms; 0 — время сохранения
}

type gameSessionIn struct {
	StartedAt  int64           `json:"startedAt"` // unix ms
	DurationMs int             `json:"durationMs"`
	Score      int             `json:"score"`
	Hits       int             `json:"hits"`
	Misses     int             `json:"misses"`
	WrongCalls int             `json:"wrongCalls"`
	BestCombo  int             `json:"bestCombo"`
	Level      int             `json:"level"`
	Lives      int             `json:"lives"`
	Options    json.RawMessage `json:"options"`
	Events     []gameEventIn   `json:"events"`
}

func (s *Server) handleSaveGameSession(w http.ResponseWriter, r *http.Request) {
	g, ok := gameByKey(r.PathValue("key"))
	if !ok {
		writeErr(w, 404, "Игра не найдена")
		return
	}
	var in gameSessionIn
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	// Пустые партии (открыл и сразу закрыл) не сохраняем — они только портят статистику.
	if len(in.Events) == 0 && in.WrongCalls == 0 {
		writeJSON(w, 200, map[string]any{"saved": false})
		return
	}
	if len(in.Events) > 3000 {
		in.Events = in.Events[:3000]
	}
	now := time.Now()
	started := time.UnixMilli(in.StartedAt)
	if in.StartedAt <= 0 || started.After(now) || now.Sub(started) > 24*time.Hour {
		started = now.Add(-time.Duration(max(in.DurationMs, 0)) * time.Millisecond)
	}
	if len(in.Options) == 0 || !json.Valid(in.Options) {
		in.Options = json.RawMessage(`{}`)
	}
	ctx := r.Context()
	uid := me(r).UserID

	var prevBest int
	_ = s.db.QueryRow(ctx, `SELECT coalesce(max(score),0) FROM game_sessions WHERE user_id=$1 AND game=$2`, uid, g.Key).Scan(&prevBest)

	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id int64
	err = tx.QueryRow(ctx, `INSERT INTO game_sessions (user_id, game, started_at, duration_ms, score, hits, misses,
			wrong_calls, best_combo, level, lives, options)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
		uid, g.Key, started, max(in.DurationMs, 0), max(in.Score, 0), max(in.Hits, 0), max(in.Misses, 0),
		max(in.WrongCalls, 0), max(in.BestCombo, 0), max(in.Level, 1), max(in.Lives, 0), in.Options).Scan(&id)
	if err != nil {
		s.fail(w, err)
		return
	}
	rows := make([][]any, 0, len(in.Events))
	for _, e := range in.Events {
		at := time.UnixMilli(e.At)
		if e.At <= 0 || at.Before(started.Add(-time.Minute)) || at.After(now.Add(time.Minute)) {
			at = now
		}
		heard := e.Heard
		if len(heard) > 200 {
			heard = heard[:200]
		}
		rows = append(rows, []any{id, uid, e.WordID, e.Hit, min(max(e.ReactionMs, 0), 600000), heard, at})
	}
	// Слова могли удалить из словаря, пока шла партия, — такие события отбрасываем,
	// а не валим сохранение всей партии на внешнем ключе.
	if len(rows) > 0 {
		ids := make([]int64, 0, len(rows))
		for _, rw := range rows {
			ids = append(ids, rw[2].(int64))
		}
		valid := map[int64]bool{}
		vr, err := tx.Query(ctx, `SELECT id FROM words WHERE id = ANY($1)`, ids)
		if err != nil {
			s.fail(w, err)
			return
		}
		for vr.Next() {
			var x int64
			if vr.Scan(&x) == nil {
				valid[x] = true
			}
		}
		vr.Close()
		filtered := rows[:0]
		for _, rw := range rows {
			if valid[rw[2].(int64)] {
				filtered = append(filtered, rw)
			}
		}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"game_events"},
			[]string{"session_id", "user_id", "word_id", "hit", "reaction_ms", "heard", "created_at"},
			pgx.CopyFromRows(filtered)); err != nil {
			s.fail(w, err)
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 201, map[string]any{"saved": true, "id": id, "prevBest": prevBest, "isRecord": in.Score > prevBest && in.Score > 0})
}

// ---- статистика игры --------------------------------------------------------

func (s *Server) handleGameStats(w http.ResponseWriter, r *http.Request) {
	g, ok := gameByKey(r.PathValue("key"))
	if !ok {
		writeErr(w, 404, "Игра не найдена")
		return
	}
	ctx := r.Context()
	uid := me(r).UserID

	type totals struct {
		Plays         int      `json:"plays"`
		Best          int      `json:"best"`
		BestCombo     int      `json:"bestCombo"`
		MaxLevel      int      `json:"maxLevel"`
		Hits          int      `json:"hits"`
		Misses        int      `json:"misses"`
		WrongCalls    int      `json:"wrongCalls"`
		Minutes       float64  `json:"minutes"`
		AvgReactMs    *float64 `json:"avgReactionMs"`
		WordsSeen     int      `json:"wordsSeen"`
		WordsMastered int      `json:"wordsMastered"`
		Today         int      `json:"today"`
	}
	var t totals
	if err := s.db.QueryRow(ctx, `SELECT count(*), coalesce(max(score),0), coalesce(max(best_combo),0), coalesce(max(level),0),
			coalesce(sum(hits),0), coalesce(sum(misses),0), coalesce(sum(wrong_calls),0),
			round(coalesce(sum(duration_ms),0)/60000.0, 1)::float8
		FROM game_sessions WHERE user_id=$1 AND game=$2`, uid, g.Key).
		Scan(&t.Plays, &t.Best, &t.BestCombo, &t.MaxLevel, &t.Hits, &t.Misses, &t.WrongCalls, &t.Minutes); err != nil {
		s.fail(w, err)
		return
	}
	tz := tzParam(r)
	// «Выучено» — слово сбивали минимум 3 раза и промахов втрое меньше, чем попаданий.
	_ = s.db.QueryRow(ctx, `
		WITH ev AS (
			SELECT e.* FROM game_events e JOIN game_sessions gs ON gs.id=e.session_id
			WHERE e.user_id=$1 AND gs.game=$2
		), per AS (
			SELECT word_id, count(*) FILTER (WHERE hit) h, count(*) FILTER (WHERE NOT hit) m FROM ev GROUP BY word_id
		)
		SELECT (SELECT round(avg(reaction_ms))::float8 FROM ev WHERE hit),
		       (SELECT count(*) FROM per), (SELECT count(*) FROM per WHERE h>=3 AND h >= 3*m),
		       (SELECT count(*) FROM ev WHERE (created_at AT TIME ZONE $3)::date = (now() AT TIME ZONE $3)::date)`,
		uid, g.Key, tz).Scan(&t.AvgReactMs, &t.WordsSeen, &t.WordsMastered, &t.Today)

	type recent struct {
		Score int       `json:"score"`
		Hits  int       `json:"hits"`
		Level int       `json:"level"`
		At    time.Time `json:"at"`
	}
	rec := []recent{}
	rows, err := s.db.Query(ctx, `SELECT score, hits, level, started_at FROM (
			SELECT * FROM game_sessions WHERE user_id=$1 AND game=$2 ORDER BY started_at DESC LIMIT 30
		) x ORDER BY started_at`, uid, g.Key)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x recent
		if rows.Scan(&x.Score, &x.Hits, &x.Level, &x.At) == nil {
			rec = append(rec, x)
		}
	}
	rows.Close()

	type hard struct {
		ID      int64  `json:"id"`
		EN      string `json:"en"`
		RU      string `json:"ru"`
		Picture string `json:"picture"`
		Hits    int    `json:"hits"`
		Misses  int    `json:"misses"`
	}
	hardest := []hard{}
	rows, err = s.db.Query(ctx, `
		SELECT w.id, w.en, w.ru, w.picture, count(*) FILTER (WHERE e.hit), count(*) FILTER (WHERE NOT e.hit)
		FROM game_events e JOIN game_sessions gs ON gs.id=e.session_id JOIN words w ON w.id=e.word_id
		WHERE e.user_id=$1 AND gs.game=$2
		GROUP BY w.id HAVING count(*) FILTER (WHERE NOT e.hit) > 0
		ORDER BY count(*) FILTER (WHERE NOT e.hit)::float / count(*) DESC, count(*) FILTER (WHERE NOT e.hit) DESC
		LIMIT 12`, uid, g.Key)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x hard
		if rows.Scan(&x.ID, &x.EN, &x.RU, &x.Picture, &x.Hits, &x.Misses) == nil {
			hardest = append(hardest, x)
		}
	}
	rows.Close()

	type lvl struct {
		Level  string `json:"level"`
		Hits   int    `json:"hits"`
		Misses int    `json:"misses"`
	}
	levels := []lvl{}
	rows, err = s.db.Query(ctx, `
		SELECT w.level, count(*) FILTER (WHERE e.hit), count(*) FILTER (WHERE NOT e.hit)
		FROM game_events e JOIN game_sessions gs ON gs.id=e.session_id JOIN words w ON w.id=e.word_id
		WHERE e.user_id=$1 AND gs.game=$2 GROUP BY w.level ORDER BY w.level`, uid, g.Key)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x lvl
		if rows.Scan(&x.Level, &x.Hits, &x.Misses) == nil {
			levels = append(levels, x)
		}
	}
	rows.Close()

	writeJSON(w, 200, map[string]any{"totals": t, "recent": rec, "hardest": hardest, "levels": levels})
}

// ---- админка: словарь -------------------------------------------------------

type adminWord struct {
	ID        int64    `json:"id"`
	EN        string   `json:"en"`
	POS       string   `json:"pos"`
	Level     string   `json:"level"`
	RU        string   `json:"ru"`
	Alts      []string `json:"alts"`
	Picture   string   `json:"picture"`
	IsEnabled bool     `json:"isEnabled"`
	Hits      int      `json:"hits"`
	Misses    int      `json:"misses"`
}

func (s *Server) handleAdminWords(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	search := strings.TrimSpace(q.Get("q"))
	level := strings.ToUpper(q.Get("level"))
	if !levelRe.MatchString(level) {
		level = ""
	}
	pic := q.Get("picture") // "", "yes", "no"
	offset, _ := strconv.Atoi(q.Get("offset"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	limit = min(max(limit, 10), 200)
	offset = max(offset, 0)

	where := `($1='' OR w.en ILIKE '%'||$1||'%' OR w.ru ILIKE '%'||$1||'%')
		AND ($2='' OR w.level=$2)
		AND ($3='' OR ($3='yes') = (w.picture<>''))`
	var total int
	if err := s.db.QueryRow(r.Context(), `SELECT count(*) FROM words w WHERE `+where, search, level, pic).Scan(&total); err != nil {
		s.fail(w, err)
		return
	}
	rows, err := s.db.Query(r.Context(), `
		SELECT w.id, w.en, w.pos, w.level, w.ru, w.alts, w.picture, w.is_enabled,
		       count(e.id) FILTER (WHERE e.hit), count(e.id) FILTER (WHERE NOT e.hit)
		FROM words w LEFT JOIN game_events e ON e.word_id=w.id
		WHERE `+where+`
		GROUP BY w.id ORDER BY lower(w.en), w.pos LIMIT $4 OFFSET $5`, search, level, pic, limit, offset)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	out := []adminWord{}
	for rows.Next() {
		var x adminWord
		if err := rows.Scan(&x.ID, &x.EN, &x.POS, &x.Level, &x.RU, &x.Alts, &x.Picture, &x.IsEnabled, &x.Hits, &x.Misses); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, map[string]any{"total": total, "items": out})
}

type wordInput struct {
	EN        string   `json:"en"`
	POS       string   `json:"pos"`
	Level     string   `json:"level"`
	RU        string   `json:"ru"`
	Alts      []string `json:"alts"`
	Picture   string   `json:"picture"`
	IsEnabled *bool    `json:"isEnabled"`
}

// Картинка показывается через <img src="data:image/svg+xml,…">, а в таком режиме
// браузер не исполняет скрипты и не грузит внешние ресурсы. Проверка ниже —
// дополнительная страховка, чтобы в БД не попадал заведомо вредный SVG.
var unsafeSVG = regexp.MustCompile(`(?i)<\s*(script|foreignobject|iframe|image|use)\b|javascript:|\son[a-z]+\s*=|href\s*=`)

func (in *wordInput) clean() string {
	in.EN = strings.TrimSpace(in.EN)
	in.RU = strings.TrimSpace(in.RU)
	in.POS = strings.TrimSpace(in.POS)
	in.Level = strings.ToUpper(strings.TrimSpace(in.Level))
	in.Picture = strings.TrimSpace(in.Picture)
	alts := []string{}
	for _, a := range in.Alts {
		if a = strings.TrimSpace(a); a != "" && !strings.EqualFold(a, in.EN) {
			alts = append(alts, a)
		}
	}
	in.Alts = alts
	switch {
	case in.EN == "" || in.RU == "":
		return "Нужны английское слово и перевод"
	case in.Level != "" && !levelRe.MatchString(in.Level):
		return "Уровень: A1, A2, B1 или B2"
	case len(in.Picture) > 30000:
		return "Картинка слишком большая (до 30 КБ)"
	case unsafeSVG.MatchString(in.Picture):
		return "В SVG нельзя использовать скрипты, ссылки и вложенные изображения"
	}
	return ""
}

func (s *Server) handleAdminCreateWord(w http.ResponseWriter, r *http.Request) {
	var in wordInput
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	if msg := in.clean(); msg != "" {
		writeErr(w, 400, msg)
		return
	}
	enabled := in.IsEnabled == nil || *in.IsEnabled
	var id int64
	err := s.db.QueryRow(r.Context(), `INSERT INTO words (en,pos,level,ru,alts,picture,is_enabled)
		VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, in.EN, in.POS, in.Level, in.RU, in.Alts, in.Picture, enabled).Scan(&id)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") {
			writeErr(w, 409, "Такое слово с этой частью речи уже есть")
			return
		}
		s.fail(w, err)
		return
	}
	// Новое слово сразу озвучиваем в фоне — первый ученик не будет ждать синтеза.
	if enabled {
		s.StartPrewarm(context.WithoutCancel(r.Context()))
	}
	writeJSON(w, 201, map[string]any{"id": id})
}

func (s *Server) handleAdminUpdateWord(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	var in wordInput
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	if msg := in.clean(); msg != "" {
		writeErr(w, 400, msg)
		return
	}
	enabled := in.IsEnabled == nil || *in.IsEnabled
	tag, err := s.db.Exec(r.Context(), `UPDATE words SET en=$2, pos=$3, level=$4, ru=$5, alts=$6, picture=$7, is_enabled=$8, updated_at=now()
		WHERE id=$1`, id, in.EN, in.POS, in.Level, in.RU, in.Alts, in.Picture, enabled)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate key") {
			writeErr(w, 409, "Такое слово с этой частью речи уже есть")
			return
		}
		s.fail(w, err)
		return
	}
	if tag.RowsAffected() == 0 {
		writeErr(w, 404, "Слово не найдено")
		return
	}
	// Поменялось написание — нужен новый клип; прежний остаётся в кэше (вдруг вернут).
	if enabled {
		s.StartPrewarm(context.WithoutCancel(r.Context()))
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// Слово с историей не удаляем, а выключаем: иначе пропадут события
// и статистика игроков по нему (ON DELETE CASCADE).
func (s *Server) handleAdminDeleteWord(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	ctx := r.Context()
	var used bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM game_events WHERE word_id=$1)`, id).Scan(&used); err != nil {
		s.fail(w, err)
		return
	}
	if used {
		if _, err := s.db.Exec(ctx, `UPDATE words SET is_enabled=false, updated_at=now() WHERE id=$1`, id); err != nil {
			s.fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"disabled": true})
		return
	}
	tag, err := s.db.Exec(ctx, `DELETE FROM words WHERE id=$1`, id)
	if err != nil {
		s.fail(w, err)
		return
	}
	if tag.RowsAffected() == 0 {
		writeErr(w, 404, "Слово не найдено")
		return
	}
	writeJSON(w, 200, map[string]any{"deleted": true})
}
