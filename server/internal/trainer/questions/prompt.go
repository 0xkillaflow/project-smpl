package questions

import (
	"fmt"
	"strings"

	"inkling/server/internal/trainer"
)

func buildPrompt(ex trainer.Exercise, m meta, answer, selected, strictness string) (string, string) {
	var types strings.Builder
	for _, c := range categories {
		fmt.Fprintf(&types, "- %s — %s: %s\n", c.Key, c.English, c.Hint)
	}
	var scale strings.Builder
	for _, r := range trainer.DefaultScale {
		fmt.Fprintf(&scale, "%d — %s\n", r.Score, r.Text)
	}
	strict := "Be fair: accept any natural, grammatical variant that conveys the meaning."
	switch strictness {
	case "lenient":
		strict = "Be lenient: tolerate minor article/preposition slips (score 8–9) as long as the question structure is correct."
	case "strict":
		strict = "Be strict: any grammar or naturalness flaw must lower the score; only native-like answers get 10."
	}

	system := `You are an experienced, friendly English teacher for Russian-speaking learners (B1–B2).
The learner translates a Russian question into English and separately labels its question type.

Your job:
1. Grade ONLY the English translation with an integer "score" 1–10 using this rubric (scale is in Russian):
` + scale.String() + `
2. The reference answers are examples, NOT the only correct options. Any natural, grammatical English that conveys the same meaning is correct. British and American variants are equally fine. Contractions vs full forms are equally fine. A missing final "?" or capital letter costs at most 1 point and only affects "spelling".
3. "acceptable" = true when the translation is correct enough to count (score >= 8).
4. "corrected": the learner's sentence with MINIMAL fixes (keep their wording when possible). If it is already correct, return it unchanged.
5. "summary": ONE short Russian sentence (max ~15 words) in the form "что не так — почему", naming the main mistake and the rule, e.g. "Нет does перед подлежащим — в Present Simple с he/she вопрос строится через does." If there are several mistakes, mention the most important one. If the answer is fully correct, say so briefly (e.g. "Всё верно, естественная фраза.").
   "feedback": in Russian, 1–3 short friendly sentences that expand on the summary (do not repeat it word for word); if the answer is correct, briefly praise and optionally mention a more natural variant.
6. "detected_type": the question type of the LEARNER'S English sentence (one of the keys below). "type_comment": one short Russian sentence about the type, only if there is something non-obvious (else empty string).
7. "skills": rate each 0–10 for THIS answer: grammar (tenses, auxiliaries, agreement), word_order (inversion, direct order in indirect questions, preposition placement), vocabulary (word choice), meaning (fidelity to the Russian), naturalness (sounds native), spelling (spelling, apostrophes, punctuation, capitalization).
8. "errors": list of concrete mistakes (empty if none). Tag each with one of: grammar, word_order, vocabulary, meaning, naturalness, spelling. Message in Russian, short, in the form "что не так → почему / как правильно".
` + strict + `

Question types:
` + types.String()

	user := fmt.Sprintf(`Russian sentence: %s
Reference answers: %s
Expected question type(s): %s
Learner's translation: %s
Learner's selected type: %s`,
		ex.Prompt,
		strings.Join(quoteAll(ex.Answers), " | "),
		strings.Join(m.Types, ", "),
		answer,
		selected,
	)
	return system, user
}

func quoteAll(xs []string) []string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = `"` + x + `"`
	}
	return out
}

func schema() map[string]any {
	typeKeys := make([]any, 0, len(categories))
	for _, c := range categories {
		typeKeys = append(typeKeys, c.Key)
	}
	skillProps := map[string]any{}
	skillReq := []any{}
	tags := []any{}
	for _, s := range trainer.LanguageSkills {
		skillProps[s.Key] = map[string]any{"type": "integer"}
		skillReq = append(skillReq, s.Key)
		tags = append(tags, s.Key)
	}
	return map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"score", "acceptable", "summary", "corrected", "feedback", "detected_type", "type_comment", "skills", "errors"},
		"properties": map[string]any{
			"score":         map[string]any{"type": "integer"},
			"acceptable":    map[string]any{"type": "boolean"},
			"summary":       map[string]any{"type": "string"},
			"corrected":     map[string]any{"type": "string"},
			"feedback":      map[string]any{"type": "string"},
			"detected_type": map[string]any{"type": "string", "enum": typeKeys},
			"type_comment":  map[string]any{"type": "string"},
			"skills": map[string]any{
				"type": "object", "additionalProperties": false,
				"required": skillReq, "properties": skillProps,
			},
			"errors": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": "object", "additionalProperties": false,
					"required": []any{"tag", "message"},
					"properties": map[string]any{
						"tag":     map[string]any{"type": "string", "enum": tags},
						"message": map[string]any{"type": "string"},
					},
				},
			},
		},
	}
}
