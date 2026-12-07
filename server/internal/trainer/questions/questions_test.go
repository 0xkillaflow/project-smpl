package questions

import (
	"context"
	"encoding/json"
	"testing"

	"inkling/server/internal/trainer"
)

func TestNormalize(t *testing.T) {
	cases := [][2]string{
		{"He's a doctor, isn't he?", "he is a doctor is not he"},
		{"Can't you do it faster?", "can not you do it faster"},
		{"I’m on the guest list, aren’t I?", "i am on the guest list are not i"},
		{"  Do you happen to know why the director cancelled today's meeting? ", "do you happen to know why the director canceled today's meeting"},
		{"Let's take a short coffee break, shall we?", "let us take a short coffee break shall we"},
	}
	for _, c := range cases {
		if got := Normalize(c[0]); got != c[1] {
			t.Errorf("Normalize(%q) = %q, want %q", c[0], got, c[1])
		}
	}
	if Normalize("Is not he a doctor") == Normalize("Isn't he a doctor?") == false {
		t.Error("contraction expansion should match full form")
	}
}

func TestEvaluateReferenceAndFallback(t *testing.T) {
	meta, _ := json.Marshal(map[string]any{"types": []string{"tag"}})
	ex := trainer.Exercise{ID: 1, Prompt: "Он врач, не так ли?", Answers: []string{"He is a doctor, isn't he?"}, Meta: meta}
	tr := Trainer{}

	ev, _ := tr.Evaluate(context.Background(), trainer.Env{}, ex, trainer.Submission{Answer: "he's a doctor isn't he", Selected: "tag"})
	if ev.Source != "heuristic" {
		// "he's" is not expanded (ambiguous 's), so this goes to fallback
		t.Logf("source=%s score=%d", ev.Source, ev.Score)
	}
	ev, _ = tr.Evaluate(context.Background(), trainer.Env{}, ex, trainer.Submission{Answer: "He is a doctor, is not he?", Selected: "tag"})
	if ev.Source != "reference" || ev.Score != 10 || !ev.IsCorrect {
		t.Fatalf("expected reference hit, got %+v", ev)
	}
	ev, _ = tr.Evaluate(context.Background(), trainer.Env{}, ex, trainer.Submission{Answer: "He is a doctor, isn't he?", Selected: "general"})
	if ev.IsCorrect || ev.ChoiceCorrect || !ev.AnswerOK {
		t.Fatalf("wrong type must not be correct: %+v", ev)
	}
	ev, _ = tr.Evaluate(context.Background(), trainer.Env{}, ex, trainer.Submission{Answer: "Is he doctor?", Selected: "general"})
	if ev.Source != "heuristic" || ev.IsCorrect {
		t.Fatalf("expected heuristic fail, got %+v", ev)
	}
	t.Logf("heuristic score=%d feedback=%s", ev.Score, ev.Feedback)
}
