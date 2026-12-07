// Package questions implements the "translate a Russian question into English
// and name its type" trainer.
package questions

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"

	"inkling/server/internal/trainer"
)

const Kind = "question_translation"

var categories = []trainer.Category{
	{Key: "general", Label: "Общий", English: "General (Yes/No)", Emoji: "🧑‍✈️", Persona: "Таможенник",
		Hint: "Ответ «да/нет». Вспомогательный/модальный глагол или be ставится перед подлежащим: Do you work here?"},
	{Key: "special", Label: "Специальный", English: "Special (Wh-)", Emoji: "🕵️", Persona: "Журналист",
		Hint: "Начинается с вопросительного слова, дальше инверсия как в общем вопросе: Where do you work?"},
	{Key: "subject", Label: "К подлежащему", English: "Subject question", Emoji: "🔦", Persona: "Следователь",
		Hint: "Who/What (или фраза Which colleague, How many students) — само подлежащее. Прямой порядок, без do/does/did: Who works here?"},
	{Key: "alternative", Label: "Альтернативный", English: "Alternative", Emoji: "🤵", Persona: "Официант",
		Hint: "Предлагает выбор через or: Do you work here or there?"},
	{Key: "tag", Label: "Разделительный", English: "Tag question", Emoji: "👀", Persona: "Параноик",
		Hint: "Утверждение + «хвостик» с противоположной полярностью: You work here, don't you?"},
	{Key: "indirect", Label: "Косвенный", English: "Indirect", Emoji: "🎩", Persona: "Аристократ",
		Hint: "Вежливая вводная + прямой порядок слов, без do/does/did: Could you tell me where you work?"},
	{Key: "negative", Label: "Отрицательный", English: "Negative", Emoji: "🤨", Persona: "Скептик",
		Hint: "Удивление или ожидание согласия, вспомогательный глагол + n't: Don't you work here?"},
}

type Trainer struct{}

func init() { trainer.Register(Trainer{}) }

func (Trainer) Info() trainer.Info {
	return trainer.Info{
		Kind:        Kind,
		ChoiceLabel: "Тип вопроса",
		ChoiceSkill: trainer.Skill{Key: "choice", Label: "Тип вопроса", Description: "Доля верно определённых типов вопроса"},
		Categories:  categories,
		Skills:      trainer.LanguageSkills,
		ScoreScale:  trainer.DefaultScale,
	}
}

type meta struct {
	Types []string `json:"types"`
	Note  string   `json:"note,omitempty"`
}

func categoryByKey(k string) (trainer.Category, bool) {
	for _, c := range categories {
		if c.Key == k {
			return c, true
		}
	}
	return trainer.Category{}, false
}

// llmVerdict is what we ask the model to return (and what we cache).
type llmVerdict struct {
	Score        int                 `json:"score"`
	Acceptable   bool                `json:"acceptable"`
	Summary      string              `json:"summary"` // short "what is wrong and why"
	Corrected    string              `json:"corrected"`
	Feedback     string              `json:"feedback"`
	DetectedType string              `json:"detected_type"`
	TypeComment  string              `json:"type_comment"`
	Skills       map[string]int      `json:"skills"`
	Errors       []trainer.ErrorItem `json:"errors"`
}

func (t Trainer) Evaluate(ctx context.Context, env trainer.Env, ex trainer.Exercise, sub trainer.Submission) (trainer.Evaluation, error) {
	var m meta
	_ = json.Unmarshal(ex.Meta, &m)
	ev := trainer.Evaluation{
		Accepted:   m.Types,
		References: ex.Answers,
		Errors:     []trainer.ErrorItem{},
	}
	if len(m.Types) > 0 {
		ev.Category = m.Types[0]
	}
	answer := strings.TrimSpace(sub.Answer)
	norm := Normalize(answer)
	typeOK := slices.Contains(m.Types, sub.Selected)

	// 0. Empty / not English.
	if norm == "" || !hasLatin(answer) {
		ev.Score = 1
		ev.Source = "reference"
		ev.ChoiceCorrect = typeOK
		ev.Feedback = "Ответ пустой или не на английском. Посмотри эталон и попробуй в следующий раз."
		ev.Corrected = first(ex.Answers)
		ev.ChoiceComment = typeExplanation(m.Types, sub.Selected, typeOK)
		ev.Skills = map[string]int{"grammar": 1, "word_order": 1, "vocabulary": 1, "meaning": 1, "naturalness": 1, "spelling": 1}
		return ev, nil
	}

	// 1. Exact match with one of the reference answers — no LLM needed.
	for _, ref := range ex.Answers {
		if Normalize(ref) == norm {
			ev.Score = 10
			ev.AnswerOK = true
			ev.ChoiceCorrect = typeOK
			ev.IsCorrect = typeOK
			ev.Source = "reference"
			ev.Corrected = ref
			ev.Skills = map[string]int{"grammar": 10, "word_order": 10, "vocabulary": 10, "meaning": 10, "naturalness": 10, "spelling": spellingScore(answer)}
			ev.Feedback = "Точно как в эталоне — отлично!"
			if !typeOK {
				ev.Feedback = "Перевод идеальный, а вот тип вопроса определён неверно."
			}
			ev.ChoiceComment = typeExplanation(m.Types, sub.Selected, typeOK)
			return ev, nil
		}
	}

	// 2. Cached LLM verdict for the same answer.
	if env.Cache != nil {
		if raw, ok := env.Cache.Get(ctx, ex.ID, norm); ok {
			var v llmVerdict
			if json.Unmarshal(raw, &v) == nil {
				t.apply(&ev, v, m, sub)
				ev.Source = "cache"
				return ev, nil
			}
		}
	}

	// 3. Ask the LLM.
	if env.Judge != nil {
		system, user := buildPrompt(ex, m, answer, sub.Selected, env.Strictness)
		res, err := env.Judge(ctx, system, user, "question_evaluation", schema())
		if err == nil {
			var v llmVerdict
			if err = json.Unmarshal([]byte(res.Content), &v); err == nil {
				t.apply(&ev, v, m, sub)
				ev.Source = "llm"
				ev.LLMLatencyMs = int(res.Latency.Milliseconds())
				if env.Cache != nil {
					env.Cache.Put(ctx, ex.ID, norm, json.RawMessage(res.Content))
				}
				return ev, nil
			}
		}
		ev.Notice = "Нейросеть не ответила (" + shorten(err.Error(), 120) + "), оценка приблизительная."
	} else {
		ev.Notice = "Проверка нейросетью не настроена — оценка приблизительная, по сходству с эталоном."
	}

	// 4. Heuristic fallback: similarity to the closest reference.
	best, bestRef := 0.0, first(ex.Answers)
	for _, ref := range ex.Answers {
		if s := similarity(norm, Normalize(ref)); s > best {
			best, bestRef = s, ref
		}
	}
	ev.Score = max(1, min(9, int(math.Round(1+8*best))))
	ev.AnswerOK = ev.Score >= trainer.PassScore
	ev.ChoiceCorrect = typeOK
	ev.IsCorrect = ev.AnswerOK && typeOK
	ev.Source = "heuristic"
	ev.Corrected = bestRef
	ev.Feedback = fmt.Sprintf("Сходство с ближайшим эталоном — %d%%. Сравни свой вариант с эталоном.", int(best*100))
	ev.ChoiceComment = typeExplanation(m.Types, sub.Selected, typeOK)
	return ev, nil
}

func (Trainer) apply(ev *trainer.Evaluation, v llmVerdict, m meta, sub trainer.Submission) {
	ev.Score = max(1, min(10, v.Score))
	ev.AnswerOK = v.Acceptable && ev.Score >= trainer.PassScore
	// The chosen type is right if it is one of the expected ones, or if it correctly
	// describes the (acceptable) sentence the learner actually wrote.
	ev.ChoiceCorrect = slices.Contains(m.Types, sub.Selected) || (v.Acceptable && v.DetectedType == sub.Selected)
	ev.IsCorrect = ev.AnswerOK && ev.ChoiceCorrect
	ev.Corrected = v.Corrected
	ev.Summary = strings.TrimSpace(v.Summary)
	ev.Feedback = v.Feedback
	ev.Skills = map[string]int{}
	for _, s := range trainer.LanguageSkills {
		ev.Skills[s.Key] = max(0, min(10, v.Skills[s.Key]))
	}
	if v.Errors != nil {
		ev.Errors = v.Errors
	}
	ev.ChoiceComment = typeExplanation(m.Types, sub.Selected, ev.ChoiceCorrect)
	if strings.TrimSpace(v.TypeComment) != "" {
		ev.ChoiceComment += " " + strings.TrimSpace(v.TypeComment)
	}
}

func typeExplanation(expected []string, selected string, ok bool) string {
	if len(expected) == 0 {
		return ""
	}
	exp, _ := categoryByKey(expected[0])
	labels := make([]string, 0, len(expected))
	for _, k := range expected {
		if c, ok := categoryByKey(k); ok {
			labels = append(labels, c.Label)
		}
	}
	if ok {
		sel, found := categoryByKey(selected)
		if !found {
			sel = exp
		}
		return fmt.Sprintf("Верно: %s «%s» — %s. %s", sel.Emoji, sel.Label, strings.ToLower(sel.Persona), sel.Hint)
	}
	sel, found := categoryByKey(selected)
	selLabel := "не выбран"
	if found {
		selLabel = "«" + sel.Label + "»"
	}
	return fmt.Sprintf("Ты выбрал %s, а здесь — %s. %s %s", selLabel, strings.Join(labels, " / "), exp.Emoji, exp.Hint)
}

func spellingScore(answer string) int {
	a := strings.TrimSpace(answer)
	s := 10
	if a != "" && !strings.HasSuffix(a, "?") && !strings.HasSuffix(a, ".") {
		s--
	}
	if a != "" && strings.ToLower(a[:1]) == a[:1] {
		s--
	}
	return s
}

func first(xs []string) string {
	if len(xs) > 0 {
		return xs[0]
	}
	return ""
}

func shorten(s string, n int) string {
	if len([]rune(s)) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}
