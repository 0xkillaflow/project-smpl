package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (s *Server) handleAdminOverview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var o struct {
		Users            int     `json:"users"`
		ActiveUsers7d    int     `json:"activeUsers7d"`
		Attempts         int     `json:"attempts"`
		AttemptsToday    int     `json:"attemptsToday"`
		LLMCalls         int     `json:"llmCalls"`
		LLMErrors        int     `json:"llmErrors"`
		LLMCalls24h      int     `json:"llmCalls24h"`
		PromptTokens     int64   `json:"promptTokens"`
		CompletionTokens int64   `json:"completionTokens"`
		AvgLatencyMs     float64 `json:"avgLatencyMs"`
		CacheEntries     int     `json:"cacheEntries"`
		CacheHits        int64   `json:"cacheHits"`
		ReferenceHits    int     `json:"referenceHits"`
		LastError        string  `json:"lastError"`
		LLMReady         bool    `json:"llmReady"`
		Model            string  `json:"model"`
		// Игры: партии всего/сегодня, сбитые слова.
		GameSessions      int `json:"gameSessions"`
		GameSessionsToday int `json:"gameSessionsToday"`
		GameHits          int `json:"gameHits"`
	}
	_ = s.db.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&o.Users)
	// Активным считается и тот, кто только играл.
	_ = s.db.QueryRow(ctx, `SELECT count(DISTINCT user_id) FROM (
		SELECT user_id FROM attempts WHERE created_at > now()-interval '7 days'
		UNION SELECT user_id FROM game_sessions WHERE started_at > now()-interval '7 days') x`).Scan(&o.ActiveUsers7d)
	_ = s.db.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE started_at::date = now()::date), coalesce(sum(hits),0)
		FROM game_sessions`).Scan(&o.GameSessions, &o.GameSessionsToday, &o.GameHits)
	_ = s.db.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE created_at::date = now()::date),
		count(*) FILTER (WHERE source='reference') FROM attempts`).Scan(&o.Attempts, &o.AttemptsToday, &o.ReferenceHits)
	_ = s.db.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE NOT ok), count(*) FILTER (WHERE created_at > now()-interval '1 day'),
		coalesce(sum(prompt_tokens),0), coalesce(sum(completion_tokens),0), coalesce(avg(latency_ms) FILTER (WHERE ok),0)::float8
		FROM llm_calls`).Scan(&o.LLMCalls, &o.LLMErrors, &o.LLMCalls24h, &o.PromptTokens, &o.CompletionTokens, &o.AvgLatencyMs)
	_ = s.db.QueryRow(ctx, `SELECT count(*), coalesce(sum(hits),0) FROM llm_cache`).Scan(&o.CacheEntries, &o.CacheHits)
	_ = s.db.QueryRow(ctx, `SELECT error FROM llm_calls WHERE NOT ok ORDER BY created_at DESC LIMIT 1`).Scan(&o.LastError)
	st := s.llmSettings(ctx)
	o.LLMReady, o.Model = st.Ready(), st.Model
	writeJSON(w, 200, o)
}

func (s *Server) handleAdminTopics(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(r.Context(), `SELECT t.id, t.slug, t.title, t.subtitle, t.emoji, t.trainer_kind, t.is_enabled, t.theory_md,
		(SELECT count(*) FROM exercises e WHERE e.topic_id=t.id) FROM topics t ORDER BY t.position, t.id`)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	type item struct {
		topicRow
		Theory    string `json:"theory"`
		Exercises int    `json:"exercises"`
	}
	out := []item{}
	for rows.Next() {
		var x item
		if err := rows.Scan(&x.ID, &x.Slug, &x.Title, &x.Subtitle, &x.Emoji, &x.TrainerKind, &x.IsEnabled, &x.Theory, &x.Exercises); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}

func (s *Server) handleAdminUpdateTopic(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	var in struct {
		Title     string `json:"title"`
		Subtitle  string `json:"subtitle"`
		Emoji     string `json:"emoji"`
		Theory    string `json:"theory"`
		IsEnabled bool   `json:"isEnabled"`
	}
	if err := decode(r, &in); err != nil || strings.TrimSpace(in.Title) == "" {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	_, err := s.db.Exec(r.Context(), `UPDATE topics SET title=$2, subtitle=$3, emoji=$4, theory_md=$5, is_enabled=$6 WHERE id=$1`,
		id, strings.TrimSpace(in.Title), in.Subtitle, in.Emoji, in.Theory, in.IsEnabled)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

type exerciseDTO struct {
	ID        int64           `json:"id"`
	Prompt    string          `json:"prompt"`
	Answers   []string        `json:"answers"`
	Meta      json.RawMessage `json:"meta"`
	IsEnabled bool            `json:"isEnabled"`
	Attempts  int             `json:"attempts"`
	Accuracy  *float64        `json:"accuracy"`
	CreatedAt time.Time       `json:"createdAt"`
}

func (s *Server) handleAdminExercises(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	rows, err := s.db.Query(r.Context(), `SELECT e.id, e.prompt, e.answers, e.meta, e.is_enabled, e.created_at,
			count(a.id), avg(CASE WHEN a.id IS NULL THEN NULL WHEN a.is_correct THEN 1.0 ELSE 0.0 END)::float8
		FROM exercises e LEFT JOIN attempts a ON a.exercise_id=e.id AND NOT a.skipped
		WHERE e.topic_id=$1 GROUP BY e.id ORDER BY e.id`, id)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	out := []exerciseDTO{}
	for rows.Next() {
		var x exerciseDTO
		var meta []byte
		if err := rows.Scan(&x.ID, &x.Prompt, &x.Answers, &meta, &x.IsEnabled, &x.CreatedAt, &x.Attempts, &x.Accuracy); err != nil {
			s.fail(w, err)
			return
		}
		x.Meta = meta
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}

type exerciseInput struct {
	Prompt    string          `json:"prompt"`
	Answers   []string        `json:"answers"`
	Meta      json.RawMessage `json:"meta"`
	IsEnabled *bool           `json:"isEnabled"`
}

func (in *exerciseInput) clean() bool {
	in.Prompt = strings.TrimSpace(in.Prompt)
	ans := []string{}
	for _, a := range in.Answers {
		if a = strings.TrimSpace(a); a != "" {
			ans = append(ans, a)
		}
	}
	in.Answers = ans
	if len(in.Meta) == 0 || !json.Valid(in.Meta) {
		in.Meta = json.RawMessage(`{}`)
	}
	return in.Prompt != "" && len(in.Answers) > 0
}

func (s *Server) handleAdminCreateExercise(w http.ResponseWriter, r *http.Request) {
	topicID, ok := pathID(r)
	var in exerciseInput
	if !ok || decode(r, &in) != nil || !in.clean() {
		writeErr(w, 400, "Нужны текст задания и хотя бы один эталонный ответ")
		return
	}
	var id int64
	err := s.db.QueryRow(r.Context(), `INSERT INTO exercises (topic_id, prompt, answers, meta) VALUES ($1,$2,$3,$4) RETURNING id`,
		topicID, in.Prompt, in.Answers, []byte(in.Meta)).Scan(&id)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate") {
			writeErr(w, 409, "Такое задание уже есть")
			return
		}
		s.fail(w, err)
		return
	}
	writeJSON(w, 201, map[string]int64{"id": id})
}

func (s *Server) handleAdminUpdateExercise(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	var in exerciseInput
	if !ok || decode(r, &in) != nil || !in.clean() {
		writeErr(w, 400, "Нужны текст задания и хотя бы один эталонный ответ")
		return
	}
	enabled := true
	if in.IsEnabled != nil {
		enabled = *in.IsEnabled
	}
	_, err := s.db.Exec(r.Context(), `UPDATE exercises SET prompt=$2, answers=$3, meta=$4, is_enabled=$5 WHERE id=$1`,
		id, in.Prompt, in.Answers, []byte(in.Meta), enabled)
	if err != nil {
		s.fail(w, err)
		return
	}
	// cached LLM verdicts may be stale after references change
	_, _ = s.db.Exec(r.Context(), `DELETE FROM llm_cache WHERE exercise_id=$1`, id)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Server) handleAdminDeleteExercise(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	// keep user history: disable when there are attempts, delete otherwise
	var n int
	_ = s.db.QueryRow(r.Context(), `SELECT count(*) FROM attempts WHERE exercise_id=$1`, id).Scan(&n)
	var err error
	if n > 0 {
		_, err = s.db.Exec(r.Context(), `UPDATE exercises SET is_enabled=false WHERE id=$1`, id)
	} else {
		_, err = s.db.Exec(r.Context(), `DELETE FROM exercises WHERE id=$1`, id)
	}
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "disabled": n > 0})
}
