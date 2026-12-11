// Package tts — озвучка слов на сервере.
//
// Синтез идёт в отдельном контейнере Kokoro-FastAPI (Kokoro-82M v1.0 на PyTorch,
// фонемы — misaki), а Go стоит перед ним шлюзом: проверяет параметры, хранит
// готовые клипы в постоянном кэше на диске и выстраивает запросы к модели в очередь.
// Раньше модель работала в браузере ученика: 90–310 МБ загрузки, WebGPU/WASM,
// зависания на части устройств — теперь браузер получает готовый mp3 в несколько КБ.
package tts

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Voices — английские голоса Kokoro-82M v1.0 (a — американский акцент, b — британский).
// Голоса других языков не берём: слова в играх английские. Список дублируется в
// ui/src/app/games/tts/voices.ts (имена и оценки для админки) — при добавлении править оба.
var Voices = []string{
	"af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
	"am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
	"bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
}

var voiceSet = func() map[string]bool {
	m := map[string]bool{}
	for _, v := range Voices {
		m[v] = true
	}
	return m
}()

// IsVoice — голос из списка выше.
func IsVoice(v string) bool { return voiceSet[v] }

// Пределы параметров. Скорость и доля смеси округляются до шага, чтобы ползунок
// в админке не плодил в кэше почти одинаковые клипы (×1,0 и ×1,003).
const (
	MaxTextLen = 200
	MinSpeed   = 0.5
	MaxSpeed   = 2
	MinRatio   = 0.05
	MaxRatio   = 0.95
	step       = 0.05
)

// Params — всё, от чего зависит звук клипа (кроме версии движка — она в имени каталога кэша).
type Params struct {
	Text  string  // уже нормализованный: так он и уходит в модель
	Voice string  // основной голос; его первая буква задаёт акцент и фонемизацию
	Mix   string  // голос для смешивания или ""
	Ratio float64 // доля Mix в смеси; 0, если Mix пуст
	Speed float64
}

// ErrBadParams — параметры клипа вне допустимого (ответ 400).
var ErrBadParams = errors.New("некорректные параметры озвучки")

// NewParams проверяет и нормализует параметры. Одинаковый звук должен давать
// одинаковый ключ кэша, поэтому всё приводится к единому виду здесь.
func NewParams(text, voice, mix string, ratio, speed float64) (Params, error) {
	t, err := NormalizeText(text)
	if err != nil {
		return Params{}, err
	}
	if !IsVoice(voice) {
		return Params{}, fmt.Errorf("%w: нет голоса %q", ErrBadParams, voice)
	}
	if math.IsNaN(speed) || speed < MinSpeed || speed > MaxSpeed {
		return Params{}, fmt.Errorf("%w: скорость %v вне %v–%v", ErrBadParams, speed, MinSpeed, MaxSpeed)
	}
	p := Params{Text: t, Voice: voice, Speed: quantize(speed, MinSpeed, MaxSpeed)}
	// Смесь с тем же голосом — это тот же голос; не заводим под неё отдельный клип.
	if mix != "" && mix != voice {
		if !IsVoice(mix) {
			return Params{}, fmt.Errorf("%w: нет голоса %q", ErrBadParams, mix)
		}
		if math.IsNaN(ratio) || ratio < MinRatio || ratio > MaxRatio {
			return Params{}, fmt.Errorf("%w: доля смеси %v вне %v–%v", ErrBadParams, ratio, MinRatio, MaxRatio)
		}
		p.Mix, p.Ratio = mix, quantize(ratio, MinRatio, MaxRatio)
	}
	return p, nil
}

// ParseQuery — параметры из адреса GET /api/tts?text=&voice=&mix=&ratio=&speed=.
func ParseQuery(q url.Values) (Params, error) {
	speed, err := strconv.ParseFloat(q.Get("speed"), 64)
	if err != nil {
		speed = 1
	}
	ratio, _ := strconv.ParseFloat(q.Get("ratio"), 64)
	return NewParams(q.Get("text"), q.Get("voice"), q.Get("mix"), ratio, speed)
}

func quantize(v, lo, hi float64) float64 {
	v = math.Round(v/step) * step
	v = math.Round(v*100) / 100 // убираем хвосты вроде 0.30000000000000004
	return min(max(v, lo), hi)
}

// NormalizeText приводит текст к виду, в котором он уходит в модель.
//
// Точка в конце — не косметика: отдельное слово без знака в конце Kokoro произносит
// с «подвешенной» интонацией и иногда глотает последний звук; с точкой — законченное,
// словарное произношение. Регистр сохраняем: «US» и «us» читаются по-разному.
func NormalizeText(s string) (string, error) {
	s = strings.NewReplacer("‘", "'", "’", "'", "“", `"`, "”", `"`).Replace(s)
	s = strings.Join(strings.Fields(s), " ")
	if s == "" {
		return "", fmt.Errorf("%w: пустой текст", ErrBadParams)
	}
	if utf8.RuneCountInString(s) > MaxTextLen {
		return "", fmt.Errorf("%w: текст длиннее %d символов", ErrBadParams, MaxTextLen)
	}
	hasLetter := false
	for _, r := range s {
		switch {
		case unicode.Is(unicode.Latin, r):
			hasLetter = true
		case unicode.IsDigit(r), r == ' ', strings.ContainsRune(`.,!?'"-;:()…`, r):
		default:
			// Голоса английские: кириллица и прочее прозвучали бы как мусор.
			return "", fmt.Errorf("%w: символ %q — только латиница, цифры и знаки препинания", ErrBadParams, r)
		}
	}
	if !hasLetter {
		return "", fmt.Errorf("%w: нет ни одной буквы", ErrBadParams)
	}
	if last, _ := utf8.DecodeLastRuneInString(s); !strings.ContainsRune(".!?…", last) {
		s += "."
	}
	return s, nil
}

// VoiceSpec — голос в синтаксисе Kokoro-FastAPI: «af_heart» или «af_heart(0.7)+af_bella(0.3)»
// (веса нормализуются на его стороне, смешиваются стили голосов — как в Python-версии Kokoro).
func (p Params) VoiceSpec() string {
	if p.Mix == "" {
		return p.Voice
	}
	return fmt.Sprintf("%s(%s)+%s(%s)", p.Voice, num(1-p.Ratio), p.Mix, num(p.Ratio))
}

// Key — имя клипа в кэше: хэш от всего, что влияет на звук.
func (p Params) Key() string {
	h := sha256.Sum256([]byte(p.VoiceSpec() + "\n" + num(p.Speed) + "\n" + p.Text))
	return hex.EncodeToString(h[:])
}

func num(f float64) string { return strconv.FormatFloat(math.Round(f*100)/100, 'f', -1, 64) }
