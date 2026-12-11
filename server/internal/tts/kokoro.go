package tts

// Клиент контейнера Kokoro-FastAPI (github.com/remsky/Kokoro-FastAPI): OpenAI-совместимый
// POST /v1/audio/speech. Протокол общий с OpenAI TTS и другими серверами, поэтому движок
// при желании можно заменить, не трогая остальной код.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Kokoro — HTTP-клиент синтеза.
type Kokoro struct {
	base   string
	apiKey string
	http   *http.Client
}

func NewKokoro(baseURL, apiKey string) *Kokoro {
	return &Kokoro{
		base:   strings.TrimRight(baseURL, "/"),
		apiKey: apiKey,
		http: &http.Client{Transport: &http.Transport{
			DialContext:           (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
			ResponseHeaderTimeout: 2 * time.Minute, // синтез длинной фразы на процессоре — секунды, но в очереди бывает дольше
			MaxIdleConnsPerHost:   4,
		}},
	}
}

// URL — адрес контейнера (для админки).
func (k *Kokoro) URL() string { return k.base }

// ErrUnavailable — контейнер не отвечает (не запущен, перезапускается, сеть).
var ErrUnavailable = errors.New("сервер озвучки недоступен")

// UpstreamError — контейнер ответил, но ошибкой.
type UpstreamError struct {
	Status int
	Body   string
}

func (e *UpstreamError) Error() string {
	return fmt.Sprintf("сервер озвучки ответил %d: %s", e.Status, e.Body)
}

// Самый длинный клип (200 символов) в mp3 — десятки килобайт; больше — явно что-то не то.
const maxClipBytes = 4 << 20

type speechRequest struct {
	Model          string  `json:"model"`
	Input          string  `json:"input"`
	Voice          string  `json:"voice"`
	Speed          float64 `json:"speed"`
	ResponseFormat string  `json:"response_format"`
	Stream         bool    `json:"stream"`
	// Нормализацию текста Kokoro-FastAPI выключаем: она рассчитана на длинные тексты
	// (адреса, единицы, числа) и могла бы «развернуть» словарное слово в другое.
	// Фонемизатор misaki со своими словарями работает и без неё.
	NormalizationOptions struct {
		Normalize bool `json:"normalize"`
	} `json:"normalization_options"`
}

// Speech синтезирует текст и возвращает mp3.
//
// mp3, а не Opus: Ogg Opus Safari декодирует только с версии 18.4, а mp3 — любой браузер.
// Клип одного слова в mp3 — несколько килобайт.
func (k *Kokoro) Speech(ctx context.Context, text, voice string, speed float64) ([]byte, error) {
	in := speechRequest{Model: "kokoro", Input: text, Voice: voice, Speed: speed, ResponseFormat: "mp3"}
	body, _ := json.Marshal(in)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, k.base+"/v1/audio/speech", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	k.auth(req)
	resp, err := k.http.Do(req)
	if err != nil {
		return nil, k.netErr(ctx, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxClipBytes+1))
	if err != nil {
		return nil, k.netErr(ctx, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, k.statusErr(resp.StatusCode, data)
	}
	if len(data) > maxClipBytes {
		return nil, errors.New("сервер озвучки вернул слишком большой клип")
	}
	if !looksLikeMP3(data) {
		return nil, fmt.Errorf("сервер озвучки вернул не mp3 (%d байт, %s)", len(data), resp.Header.Get("Content-Type"))
	}
	return data, nil
}

// Version — версия Kokoro-FastAPI. Она входит в имя каталога кэша: другой образ — другая
// модель, фонемизатор или кодек, а значит, и другой звук.
func (k *Kokoro) Version(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, k.base+"/openapi.json", nil)
	if err != nil {
		return "", err
	}
	k.auth(req)
	resp, err := k.http.Do(req)
	if err != nil {
		return "", k.netErr(ctx, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", k.statusErr(resp.StatusCode, b)
	}
	var doc struct {
		Info struct {
			Title   string `json:"title"`
			Version string `json:"version"`
		} `json:"info"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&doc); err != nil {
		return "", fmt.Errorf("не разобрал ответ сервера озвучки: %w", err)
	}
	if doc.Info.Version == "" {
		return "", errors.New("сервер озвучки не сообщил свою версию")
	}
	return doc.Info.Version, nil
}

// statusErr: 502/503/504 отвечает шлюз tts-gate, пока контейнер озвучки перезапускается или
// ещё не поднялся, — это «временно недоступен», а не ошибка конкретного слова. Иначе
// предозвучка во время рестарта контейнера помечала бы слова неудачными и пропускала их.
func (k *Kokoro) statusErr(status int, body []byte) error {
	switch status {
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return fmt.Errorf("%w (%s): ответ %d", ErrUnavailable, k.base, status)
	}
	return &UpstreamError{Status: status, Body: shorten(string(body))}
}

func (k *Kokoro) auth(req *http.Request) {
	if k.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+k.apiKey)
	}
}

// netErr: обрыв по нашему тайм-ауту — это тайм-аут, всё остальное сетевое — «недоступен».
func (k *Kokoro) netErr(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return fmt.Errorf("%w (%s): %v", ErrUnavailable, k.base, err)
}

func looksLikeMP3(b []byte) bool {
	if len(b) < 4 {
		return false
	}
	return bytes.HasPrefix(b, []byte("ID3")) || (b[0] == 0xFF && b[1]&0xE0 == 0xE0)
}

func shorten(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}
