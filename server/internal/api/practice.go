package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"inkling/server/internal/llm"
	"inkling/server/internal/trainer"
	"inkling/server/internal/trainer/questions"
)

type topicRow struct {
	ID          int64  `json:"id"`
	Slug        string `json:"slug"`
	Title       string `json:"title"`
	Subtitle    string `json:"subtitle"`
	Emoji       string `json:"emoji"`
	TrainerKind string `json:"trainerKind"`
	IsEnabled   bool   `json:"isEnabled"`
}

func (s *Server) topicBySlug(ctx context.Context, slug string) (topicRow, string, error) {
	var t topicRow
	var theory string
	err := s.db.QueryRow(ctx, `SELECT id, slug, title, subtitle, emoji, trainer_kind, is_enabled, theory_md
		FROM topics WHERE slug=$1 AND is_enabled`, slug).
		Scan(&t.ID, &t.Slug, &t.Title, &t.Subtitle, &t.Emoji, &t.TrainerKind, &t.IsEnabled, &theory)
	return t, theory, err
}

func (s *Server) handleTopics(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(r.Context(), `
		SELECT t.id, t.slug, t.title, t.subtitle, t.emoji, t.trainer_kind, t.is_enabled,
		       (SELECT count(*) FROM exercises e WHERE e.topic_id=t.id AND e.is_enabled),
		       coalesce(a.n,0), coalesce(a.correct,0), a.avg_score, a.last_at
		FROM topics t
		LEFT JOIN LATERAL (
			SELECT count(*) n, count(*) FILTER (WHERE is_correct) correct,
			       round(avg(score)::numeric,1)::float8 avg_score, max(created_at) last_at
			FROM attempts WHERE topic_id=t.id AND user_id=$1 AND NOT skipped
		) a ON true
		WHERE t.is_enabled ORDER BY t.position, t.id`, me(r).UserID)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	type item struct {
		topicRow
		Exercises int        `json:"exercises"`
		Attempts  int        `json:"attempts"`
		Correct   int        `json:"correct"`
		AvgScore  *float64   `json:"avgScore"`
		LastAt    *time.Time `json:"lastAt"`
	}
	out := []item{}
	for rows.Next() {
		var x item
		if err := rows.Scan(&x.ID, &x.Slug, &x.Title, &x.Subtitle, &x.Emoji, &x.TrainerKind, &x.IsEnabled,
			&x.Exercises, &x.Attempts, &x.Correct, &x.AvgScore, &x.LastAt); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}

func (s *Server) handleTopic(w http.ResponseWriter, r *http.Request) {
	t, theory, err := s.topicBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.fail(w, err)
		return
	}
	tr, ok := trainer.Get(t.TrainerKind)
	if !ok {
		writeErr(w, 500, "Неизвестный тип тренажёра")
		return
	}
	writeJSON(w, 200, map[string]any{"topic": t, "theory": theory, "trainer": tr.Info()})
}

func (s *Server) handleNext(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	t, _, err := s.topicBySlug(ctx, r.PathValue("slug"))
	if err != nil {
		s.fail(w, err)
		return
	}
	var total int
	_ = s.db.QueryRow(ctx, `SELECT count(*) FROM exercises WHERE topic_id=$1 AND is_enabled`, t.ID).Scan(&total)
	if total == 0 {
		writeErr(w, 404, "В теме пока нет упражнений")
		return
	}
	avoid := min(10, total/2)
	exclude, _ := strconv.ParseInt(r.URL.Query().Get("exclude"), 10, 64)

	// How the next sentence is picked (practice is endless, not a list):
	//
	//  * Every enabled sentence can come up; the order is random.
	//  * The fewer times a sentence has been shown, the higher its chance. Shown count is
	//    measured relative to the least-shown sentence ("lag"), weight ~ 1/(1+lag)^2, so
	//    sentences that fell behind catch up quickly and none gets lost. Effectively the
	//    whole set goes round in random "laps".
	//  * Sentences you answered wrong get up to x2.5 weight, so mistakes come back sooner.
	//  * The last few shown sentences are excluded to avoid immediate repeats.
	//
	// Weighted random choice uses Efraimidis–Spirakis: ORDER BY random()^(1/weight) DESC.
	var id int64
	var prompt string
	err = s.db.QueryRow(ctx, `
		WITH st AS (
			SELECT exercise_id, count(*) n,
			       avg(CASE WHEN is_correct THEN 1.0 ELSE 0.0 END) acc
			FROM attempts WHERE user_id=$1 AND topic_id=$2 GROUP BY exercise_id
		), pool AS (
			SELECT e.id, e.prompt, coalesce(st.n, 0) n, coalesce(st.acc, 1.0) acc
			FROM exercises e LEFT JOIN st ON st.exercise_id=e.id
			WHERE e.topic_id=$2 AND e.is_enabled
		), recent AS (
			SELECT exercise_id FROM attempts WHERE user_id=$1 AND topic_id=$2
			ORDER BY created_at DESC LIMIT $3
		)
		SELECT id, prompt FROM pool
		WHERE id <> $4 AND id NOT IN (SELECT exercise_id FROM recent)
		ORDER BY power(random(),
		      1.0 / ((1.0 + 1.5 * (1.0 - acc)) / power(1.0 + n - (SELECT min(n) FROM pool), 2))) DESC
		LIMIT 1`, me(r).UserID, t.ID, avoid, exclude).Scan(&id, &prompt)
	if err != nil {
		// everything is "recent" — fall back to any exercise
		err = s.db.QueryRow(ctx, `SELECT id, prompt FROM exercises WHERE topic_id=$1 AND is_enabled AND id<>$2
			ORDER BY random() LIMIT 1`, t.ID, exclude).Scan(&id, &prompt)
		if err != nil {
			s.fail(w, err)
			return
		}
	}
	var seen int
	var lastScore *int
	_ = s.db.QueryRow(ctx, `SELECT count(*), (SELECT score FROM attempts WHERE user_id=$1 AND exercise_id=$2 AND NOT skipped ORDER BY created_at DESC LIMIT 1)
		FROM attempts WHERE user_id=$1 AND exercise_id=$2`, me(r).UserID, id).Scan(&seen, &lastScore)
	writeJSON(w, 200, map[string]any{"id": id, "prompt": prompt, "seen": seen, "lastScore": lastScore})
}

type dbCache struct{ s *Server }

func (c dbCache) Get(ctx context.Context, exID int64, norm string) (json.RawMessage, bool) {
	var raw []byte
	err := c.s.db.QueryRow(ctx, `UPDATE llm_cache SET hits=hits+1 WHERE exercise_id=$1 AND normalized=$2 AND selected=''
		RETURNING result`, exID, norm).Scan(&raw)
	return raw, err == nil
}

func (c dbCache) Put(ctx context.Context, exID int64, norm string, v json.RawMessage) {
	_, _ = c.s.db.Exec(ctx, `INSERT INTO llm_cache (exercise_id, normalized, selected, result) VALUES ($1,$2,'',$3)
		ON CONFLICT DO NOTHING`, exID, norm, []byte(v))
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid := me(r).UserID
	t, _, err := s.topicBySlug(ctx, r.PathValue("slug"))
	if err != nil {
		s.fail(w, err)
		return
	}
	tr, ok := trainer.Get(t.TrainerKind)
	if !ok {
		writeErr(w, 500, "Неизвестный тип тренажёра")
		return
	}
	var in struct {
		ExerciseID int64  `json:"exerciseId"`
		Answer     string `json:"answer"`
		Selected   string `json:"selected"`
		DurationMs int    `json:"durationMs"`
		Skipped    bool   `json:"skipped"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	in.Answer = strings.TrimSpace(in.Answer)
	if len(in.Answer) > 500 {
		writeErr(w, 400, "Слишком длинный ответ")
		return
	}
	in.DurationMs = max(0, min(in.DurationMs, 60*60*1000))

	var ex trainer.Exercise
	var meta []byte
	err = s.db.QueryRow(ctx, `SELECT id, topic_id, prompt, answers, meta FROM exercises WHERE id=$1 AND topic_id=$2`,
		in.ExerciseID, t.ID).Scan(&ex.ID, &ex.TopicID, &ex.Prompt, &ex.Answers, &meta)
	if err != nil {
		s.fail(w, err)
		return
	}
	ex.Meta = meta
	var note struct {
		Types []string `json:"types"`
		Note  string   `json:"note"`
	}
	_ = json.Unmarshal(meta, &note)

	var ev trainer.Evaluation
	if in.Skipped {
		ev = trainer.Evaluation{Source: "skip", Accepted: note.Types, References: ex.Answers, Errors: []trainer.ErrorItem{},
			Feedback: "Пропущено. Вот как это можно сказать:"}
		if len(note.Types) > 0 {
			ev.Category = note.Types[0]
		}
		if len(ex.Answers) > 0 {
			ev.Corrected = ex.Answers[0]
		}
	} else {
		if in.Answer == "" {
			writeErr(w, 400, "Введите перевод")
			return
		}
		st := s.llmSettings(ctx)
		env := trainer.Env{Cache: dbCache{s}, Strictness: st.Strictness}
		if st.Ready() {
			env.Judge = func(ctx context.Context, system, user, name string, schema map[string]any) (llm.Result, error) {
				res, err := s.llm.ChatJSON(ctx, st, system, user, name, schema)
				s.logLLM(ctx, uid, st.Model, "evaluate", res, err)
				return res, err
			}
		}
		ev, err = tr.Evaluate(ctx, env, ex, trainer.Submission{Answer: in.Answer, Selected: in.Selected})
		if err != nil {
			s.fail(w, err)
			return
		}
	}

	var skills, errs []byte
	if ev.Skills != nil {
		skills, _ = json.Marshal(ev.Skills)
	}
	errs, _ = json.Marshal(ev.Errors)
	var score *int
	if !in.Skipped {
		score = &ev.Score
	}
	var attemptID int64
	err = s.db.QueryRow(ctx, `INSERT INTO attempts (user_id, topic_id, exercise_id, answer, category, selected, skipped,
			is_correct, choice_correct, score, source, feedback, corrected, skills, errors, duration_ms, answer_words, llm_latency_ms, summary)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
		uid, t.ID, ex.ID, in.Answer, ev.Category, in.Selected, in.Skipped, ev.IsCorrect, ev.ChoiceCorrect, score,
		ev.Source, ev.Feedback, ev.Corrected, skills, errs, in.DurationMs, questions.Words(in.Answer), ev.LLMLatencyMs, ev.Summary).Scan(&attemptID)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"attemptId": attemptID, "skipped": in.Skipped, "note": note.Note, "evaluation": ev})
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	t, _, err := s.topicBySlug(ctx, r.PathValue("slug"))
	if err != nil {
		s.fail(w, err)
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 30
	}
	rows, err := s.db.Query(ctx, `SELECT a.id, e.prompt, a.answer, a.selected, a.category, a.skipped, a.is_correct,
			a.choice_correct, a.score, a.source, a.summary, a.feedback, a.corrected, a.duration_ms, a.created_at
		FROM attempts a JOIN exercises e ON e.id=a.exercise_id
		WHERE a.user_id=$1 AND a.topic_id=$2 ORDER BY a.created_at DESC LIMIT $3`, me(r).UserID, t.ID, limit)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	type item struct {
		ID            int64     `json:"id"`
		Prompt        string    `json:"prompt"`
		Answer        string    `json:"answer"`
		Selected      string    `json:"selected"`
		Category      string    `json:"category"`
		Skipped       bool      `json:"skipped"`
		IsCorrect     bool      `json:"isCorrect"`
		ChoiceCorrect bool      `json:"choiceCorrect"`
		Score         *int      `json:"score"`
		Source        string    `json:"source"`
		Summary       string    `json:"summary"`
		Feedback      string    `json:"feedback"`
		Corrected     string    `json:"corrected"`
		DurationMs    int       `json:"durationMs"`
		CreatedAt     time.Time `json:"createdAt"`
	}
	out := []item{}
	for rows.Next() {
		var x item
		if err := rows.Scan(&x.ID, &x.Prompt, &x.Answer, &x.Selected, &x.Category, &x.Skipped, &x.IsCorrect, &x.ChoiceCorrect,
			&x.Score, &x.Source, &x.Summary, &x.Feedback, &x.Corrected, &x.DurationMs, &x.CreatedAt); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}
