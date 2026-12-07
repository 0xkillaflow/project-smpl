package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"inkling/server/internal/llm"
)

var defaultLLM = llm.Settings{
	Enabled:    true,
	BaseURL:    "https://api.openai.com/v1",
	Model:      "gpt-4.1-mini",
	TimeoutSec: 30,
	Strictness: "normal",
}

func (s *Server) getSetting(ctx context.Context, key string) (string, bool, error) {
	var v string
	err := s.db.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1`, key).Scan(&v)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (s *Server) setSetting(ctx context.Context, key, value string) error {
	_, err := s.db.Exec(ctx, `INSERT INTO settings(key,value) VALUES ($1,$2)
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, key, value)
	return err
}

func (s *Server) llmSettings(ctx context.Context) llm.Settings {
	st := defaultLLM
	if v, ok, _ := s.getSetting(ctx, "llm"); ok {
		_ = json.Unmarshal([]byte(v), &st)
	}
	return st
}

type settingsView struct {
	llm.Settings
	APIKey     string `json:"apiKey"` // always empty on read
	APIKeySet  bool   `json:"apiKeySet"`
	APIKeyHint string `json:"apiKeyHint"`
}

func viewOf(st llm.Settings) settingsView {
	v := settingsView{Settings: st, APIKeySet: st.APIKey != ""}
	if k := st.APIKey; len(k) > 8 {
		v.APIKeyHint = k[:3] + "…" + k[len(k)-4:]
	}
	return v
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, viewOf(s.llmSettings(r.Context())))
}

type settingsInput struct {
	llm.Settings
	ClearAPIKey bool `json:"clearApiKey"`
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var in settingsInput
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	cur := s.llmSettings(r.Context())
	next := in.Settings
	next.APIKey = strings.TrimSpace(next.APIKey)
	if next.APIKey == "" && !in.ClearAPIKey {
		next.APIKey = cur.APIKey
	}
	next.Model = strings.TrimSpace(next.Model)
	next.BaseURL = strings.TrimSpace(next.BaseURL)
	if next.TimeoutSec <= 0 || next.TimeoutSec > 300 {
		next.TimeoutSec = 30
	}
	if x := strings.TrimSpace(next.ExtraJSON); x != "" {
		var m map[string]any
		if json.Unmarshal([]byte(x), &m) != nil {
			writeErr(w, 400, "Доп. параметры должны быть JSON-объектом")
			return
		}
	}
	switch next.Strictness {
	case "lenient", "normal", "strict":
	default:
		next.Strictness = "normal"
	}
	raw, _ := json.Marshal(next)
	if err := s.setSetting(r.Context(), "llm", string(raw)); err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, viewOf(next))
}

// handleTestSettings sends a tiny structured request with the saved (or provided) settings.
func (s *Server) handleTestSettings(w http.ResponseWriter, r *http.Request) {
	st := s.llmSettings(r.Context())
	var in settingsInput
	if r.ContentLength > 0 && decode(r, &in) == nil {
		key := st.APIKey
		st = in.Settings
		if strings.TrimSpace(st.APIKey) == "" {
			st.APIKey = key
		}
	}
	if st.APIKey == "" || st.Model == "" {
		writeErr(w, 400, "Укажите API-ключ и модель")
		return
	}
	schema := map[string]any{
		"type": "object", "additionalProperties": false,
		"required":   []any{"reply"},
		"properties": map[string]any{"reply": map[string]any{"type": "string"}},
	}
	start := time.Now()
	res, err := s.llm.ChatJSON(r.Context(), st, "Reply with JSON.", `Say "pong" in the reply field.`, "ping", schema)
	s.logLLM(r.Context(), me(r).UserID, st.Model, "test", res, err)
	if err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error(), "latencyMs": time.Since(start).Milliseconds()})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "reply": res.Content, "model": res.Model, "latencyMs": res.Latency.Milliseconds(),
		"promptTokens": res.Usage.PromptTokens, "completionTokens": res.Usage.CompletionTokens})
}

// handleListModels returns the models available for the saved (or just typed)
// key + base URL, so the admin chooses from a real list instead of guessing ids.
func (s *Server) handleListModels(w http.ResponseWriter, r *http.Request) {
	st := s.llmSettings(r.Context())
	var in settingsInput
	if r.ContentLength > 0 && decode(r, &in) == nil {
		if k := strings.TrimSpace(in.APIKey); k != "" {
			st.APIKey = k // not saved yet: allow listing before pressing "Save"
		}
		if b := strings.TrimSpace(in.BaseURL); b != "" {
			st.BaseURL = b
		}
	}
	if st.APIKey == "" {
		writeErr(w, 400, "Сначала укажите API-ключ")
		return
	}
	models, err := s.llm.ListModels(r.Context(), st)
	if err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, models)
}

func (s *Server) logLLM(ctx context.Context, userID int64, model, purpose string, res llm.Result, err error) {
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	var uid any
	if userID > 0 {
		uid = userID
	}
	_, _ = s.db.Exec(context.WithoutCancel(ctx), `INSERT INTO llm_calls (user_id,model,purpose,prompt_tokens,completion_tokens,latency_ms,ok,error)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, uid, model, purpose, res.Usage.PromptTokens, res.Usage.CompletionTokens,
		res.Latency.Milliseconds(), err == nil, msg)
}
