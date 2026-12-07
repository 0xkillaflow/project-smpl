// Package llm is a tiny OpenAI-compatible Chat Completions client with
// structured (JSON-schema) output. No SDK on purpose: works with any
// OpenAI-compatible endpoint (OpenAI, Azure proxy, OpenRouter, local LLMs).
package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Settings struct {
	Enabled     bool   `json:"enabled"`
	APIKey      string `json:"apiKey"`
	BaseURL     string `json:"baseUrl"`
	Model       string `json:"model"`
	Temperature string `json:"temperature"` // empty = do not send (some reasoning models reject it)
	TimeoutSec  int    `json:"timeoutSec"`
	ExtraJSON   string `json:"extraJson"`  // merged into the request body, e.g. {"reasoning_effort":"low"}
	Strictness  string `json:"strictness"` // lenient | normal | strict
}

func (s Settings) Ready() bool { return s.Enabled && s.APIKey != "" && s.Model != "" }

type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
}

type Result struct {
	Content string
	Usage   Usage
	Latency time.Duration
	Model   string
}

type Client struct{ http *http.Client }

func NewClient() *Client { return &Client{http: &http.Client{}} }

// ChatJSON sends a system+user message pair and forces a JSON answer matching schema.
func (c *Client) ChatJSON(ctx context.Context, s Settings, system, user, schemaName string, schema map[string]any) (Result, error) {
	timeout := time.Duration(s.TimeoutSec) * time.Second
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	body := map[string]any{
		"model": s.Model,
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": user},
		},
		"response_format": map[string]any{
			"type": "json_schema",
			"json_schema": map[string]any{
				"name":   schemaName,
				"strict": true,
				"schema": schema,
			},
		},
	}
	if t := strings.TrimSpace(s.Temperature); t != "" {
		if f, err := strconv.ParseFloat(t, 64); err == nil {
			body["temperature"] = f
		}
	}
	if x := strings.TrimSpace(s.ExtraJSON); x != "" {
		var extra map[string]any
		if err := json.Unmarshal([]byte(x), &extra); err != nil {
			return Result{}, fmt.Errorf("extra params JSON is invalid: %w", err)
		}
		for k, v := range extra {
			body[k] = v
		}
	}
	raw, _ := json.Marshal(body)

	base := strings.TrimRight(s.BaseURL, "/")
	if base == "" {
		base = "https://api.openai.com/v1"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		return Result{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.APIKey)

	start := time.Now()
	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Latency: time.Since(start)}, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	lat := time.Since(start)

	if resp.StatusCode >= 300 {
		var e struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(data, &e)
		msg := e.Error.Message
		if msg == "" {
			msg = strings.TrimSpace(string(data))
			if len(msg) > 300 {
				msg = msg[:300]
			}
		}
		return Result{Latency: lat}, fmt.Errorf("openai %d: %s", resp.StatusCode, msg)
	}

	var out struct {
		Model   string `json:"model"`
		Choices []struct {
			Message struct {
				Content string `json:"content"`
				Refusal string `json:"refusal"`
			} `json:"message"`
		} `json:"choices"`
		Usage Usage `json:"usage"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return Result{Latency: lat}, fmt.Errorf("bad response: %w", err)
	}
	if len(out.Choices) == 0 {
		return Result{Latency: lat, Usage: out.Usage}, errors.New("empty response")
	}
	if out.Choices[0].Message.Refusal != "" {
		return Result{Latency: lat, Usage: out.Usage}, errors.New("model refused: " + out.Choices[0].Message.Refusal)
	}
	return Result{Content: out.Choices[0].Message.Content, Usage: out.Usage, Latency: lat, Model: out.Model}, nil
}

// Model is one entry of GET {base}/models.
type Model struct {
	ID      string `json:"id"`
	OwnedBy string `json:"owned_by"`
	Created int64  `json:"created"`
}

// nonChatMarkers: models whose id contains one of these cannot answer chat
// completions (embeddings, speech, images…). We hide them from the admin picker
// so the admin is not tempted to choose a model that will always fail.
var nonChatMarkers = []string{
	"embedding", "whisper", "tts", "dall-e", "davinci", "babbage", "moderation",
	"image", "audio", "realtime", "transcribe", "search", "sora", "computer-use",
}

// ListModels asks the provider which models this key can use. It exists so the
// admin picks a real model id from a list instead of guessing its exact name.
func (c *Client) ListModels(ctx context.Context, s Settings) ([]Model, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	base := strings.TrimRight(s.BaseURL, "/")
	if base == "" {
		base = "https://api.openai.com/v1"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+s.APIKey)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(data, &e)
		if e.Error.Message == "" {
			e.Error.Message = resp.Status
		}
		return nil, fmt.Errorf("models %d: %s", resp.StatusCode, e.Error.Message)
	}
	var out struct {
		Data []Model `json:"data"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("bad models response: %w", err)
	}
	models := make([]Model, 0, len(out.Data))
	for _, m := range out.Data {
		id := strings.ToLower(m.ID)
		skip := false
		for _, bad := range nonChatMarkers {
			if strings.Contains(id, bad) {
				skip = true
				break
			}
		}
		if !skip {
			models = append(models, m)
		}
	}
	// newest first: the most recent models are usually what you want
	sort.Slice(models, func(i, j int) bool {
		if models[i].Created != models[j].Created {
			return models[i].Created > models[j].Created
		}
		return models[i].ID < models[j].ID
	})
	return models, nil
}
