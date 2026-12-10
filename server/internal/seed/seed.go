// Package seed creates built-in topics (theory + exercises) on first start.
// A topic is seeded only when its slug does not exist yet, so admin edits are
// never overwritten. New built-in topics are added here.
package seed

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"

	"inkling/server/internal/trainer/questions"
)

//go:embed questions_theory.md
var questionsTheory string

//go:embed questions_exercises.json
var questionsExercises []byte

type seedExercise struct {
	RU    string   `json:"ru"`
	EN    []string `json:"en"`
	Types []string `json:"types"`
	Note  string   `json:"note,omitempty"`
}

type topic struct {
	Slug, Title, Subtitle, Emoji, Kind, Theory string
	Position                                   int
	Exercises                                  []byte
}

var topics = []topic{
	{
		Slug: "questions", Title: "Вопросы в английском", Subtitle: "7 типов вопросов: от «таможенника» до «аристократа»",
		Emoji: "❓", Kind: questions.Kind, Theory: questionsTheory, Position: 1, Exercises: questionsExercises,
	},
}

func Run(ctx context.Context, pool *pgxpool.Pool) error {
	// Словарь и картинки для игр живут отдельно от тем.
	if err := seedWords(ctx, pool); err != nil {
		return err
	}
	for _, t := range topics {
		var exists bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM topics WHERE slug=$1)`, t.Slug).Scan(&exists); err != nil {
			return err
		}
		if exists {
			continue
		}
		var items []seedExercise
		if err := json.Unmarshal(t.Exercises, &items); err != nil {
			return fmt.Errorf("seed %s: %w", t.Slug, err)
		}
		tx, err := pool.Begin(ctx)
		if err != nil {
			return err
		}
		var id int64
		if err := tx.QueryRow(ctx, `INSERT INTO topics (slug,title,subtitle,emoji,trainer_kind,theory_md,position)
			VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
			t.Slug, t.Title, t.Subtitle, t.Emoji, t.Kind, t.Theory, t.Position).Scan(&id); err != nil {
			_ = tx.Rollback(ctx)
			return err
		}
		for _, e := range items {
			meta, _ := json.Marshal(map[string]any{"types": e.Types, "note": e.Note})
			if _, err := tx.Exec(ctx, `INSERT INTO exercises (topic_id,prompt,answers,meta) VALUES ($1,$2,$3,$4)
				ON CONFLICT (topic_id,prompt) DO NOTHING`, id, e.RU, dedupe(e.EN), meta); err != nil {
				_ = tx.Rollback(ctx)
				return err
			}
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
		slog.Info("topic seeded", "slug", t.Slug, "exercises", len(items))
	}
	return nil
}

func dedupe(xs []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}
