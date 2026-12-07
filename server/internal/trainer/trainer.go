// Package trainer defines the contract every exercise mechanic implements.
// A topic is bound to one trainer kind; the API layer, statistics and the UI
// stats block are generic and only rely on what is declared here.
package trainer

import (
	"context"
	"encoding/json"

	"inkling/server/internal/llm"
)

type Exercise struct {
	ID      int64           `json:"id"`
	TopicID int64           `json:"topicId"`
	Prompt  string          `json:"prompt"`
	Answers []string        `json:"answers"`
	Meta    json.RawMessage `json:"meta"`
}

type Submission struct {
	Answer   string `json:"answer"`
	Selected string `json:"selected"`
}

type ErrorItem struct {
	Tag     string `json:"tag"`
	Message string `json:"message"`
}

type Evaluation struct {
	Score         int    `json:"score"`
	IsCorrect     bool   `json:"isCorrect"`
	AnswerOK      bool   `json:"answerOk"`
	ChoiceCorrect bool   `json:"choiceCorrect"`
	Source        string `json:"source"` // reference | cache | llm | heuristic
	// Summary is a one-sentence "what is wrong and why" from the LLM (empty when
	// the answer was checked without it). Feedback is the longer explanation.
	Summary       string         `json:"summary"`
	Feedback      string         `json:"feedback"`
	Corrected     string         `json:"corrected"`
	ChoiceComment string         `json:"choiceComment"`
	Category      string         `json:"category"`
	Accepted      []string       `json:"accepted"`
	References    []string       `json:"references"`
	Skills        map[string]int `json:"skills,omitempty"`
	Errors        []ErrorItem    `json:"errors"`
	LLMLatencyMs  int            `json:"llmLatencyMs"`
	Notice        string         `json:"notice,omitempty"`
}

// Category is a class of exercise the learner must recognise (e.g. question type).
type Category struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	English string `json:"english"`
	Emoji   string `json:"emoji"`
	Persona string `json:"persona"`
	Hint    string `json:"hint"`
}

// Skill is one axis of the radar (Kiviat) chart.
type Skill struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Description string `json:"description"`
}

type Info struct {
	Kind        string     `json:"kind"`
	ChoiceLabel string     `json:"choiceLabel"`
	ChoiceSkill Skill      `json:"choiceSkill"` // radar axis computed from choice accuracy
	Categories  []Category `json:"categories"`
	Skills      []Skill    `json:"skills"`
	ScoreScale  []ScaleRow `json:"scoreScale"`
}

type ScaleRow struct {
	Score int    `json:"score"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

// Cache stores LLM verdicts per exercise + normalized answer.
type Cache interface {
	Get(ctx context.Context, exerciseID int64, normalized string) (json.RawMessage, bool)
	Put(ctx context.Context, exerciseID int64, normalized string, v json.RawMessage)
}

// Judge calls the configured LLM (and logs usage). Nil when LLM is not configured.
type Judge func(ctx context.Context, system, user, schemaName string, schema map[string]any) (llm.Result, error)

type Env struct {
	Judge      Judge
	Cache      Cache
	Strictness string
}

type Trainer interface {
	Info() Info
	Evaluate(ctx context.Context, env Env, ex Exercise, sub Submission) (Evaluation, error)
}

var registry = map[string]Trainer{}

func Register(t Trainer)              { registry[t.Info().Kind] = t }
func Get(kind string) (Trainer, bool) { t, ok := registry[kind]; return t, ok }

// LanguageSkills are the common radar axes for translation-style trainers.
var LanguageSkills = []Skill{
	{Key: "grammar", Label: "Грамматика", Description: "Времена, вспомогательные глаголы, согласование подлежащего и сказуемого"},
	{Key: "word_order", Label: "Порядок слов", Description: "Инверсия в вопросах, прямой порядок в косвенных, место предлогов"},
	{Key: "vocabulary", Label: "Лексика", Description: "Точность и уместность выбранных слов и выражений"},
	{Key: "meaning", Label: "Точность смысла", Description: "Насколько перевод передаёт смысл исходной фразы"},
	{Key: "naturalness", Label: "Естественность", Description: "Звучит ли фраза так, как сказал бы носитель"},
	{Key: "spelling", Label: "Орфография", Description: "Написание слов, апострофы, пунктуация, заглавные буквы"},
}

// DefaultScale is the 1–10 grading scale shared by translation trainers.
var DefaultScale = []ScaleRow{
	{10, "Идеально", "Грамматически верно, естественно, точно передаёт смысл. Так сказал бы носитель."},
	{9, "Отлично", "Всё верно, есть микро-неточность стиля или выбор чуть менее естественного слова."},
	{8, "Хорошо", "Структура и смысл верны; мелочь: артикль, пунктуация, опечатка. Считается правильным."},
	{7, "Почти", "Одна заметная ошибка, не ломающая структуру вопроса (предлог, форма слова, лексика)."},
	{6, "Средне", "Смысл понятен, но ошибка в грамматике: время, форма глагола, согласование."},
	{5, "Слабовато", "Ошибка в самой структуре вопроса: нет вспомогательного глагола, нет инверсии или лишняя инверсия."},
	{4, "Плохо", "Несколько серьёзных ошибок; смысл угадывается с трудом."},
	{3, "Очень плохо", "Структура разрушена, смысл частично потерян."},
	{2, "Мимо", "Отдельные верные слова, но это не перевод исходной фразы."},
	{1, "Нет ответа", "Пусто, не по-английски или не имеет отношения к заданию."},
}

// PassScore — минимальная оценка, при которой перевод засчитывается.
const PassScore = 8
