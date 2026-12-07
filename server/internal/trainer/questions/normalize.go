package questions

import (
	"regexp"
	"strings"
	"unicode"
)

var (
	contractions = []struct{ from, to string }{
		{"won't", "will not"}, {"can't", "can not"}, {"cannot", "can not"}, {"shan't", "shall not"},
		{"ain't", "am not"}, {"n't", " not"},
		{"i'm", "i am"}, {"'re", " are"}, {"'ve", " have"}, {"'ll", " will"},
		{"let's", "let us"},
	}
	// pronoun/wh-word + 's is almost always "is" in questions (he's, what's, there's…)
	isContraction = regexp.MustCompile(`\b(he|she|it|that|this|what|who|where|when|why|how|there|here)'s\b`)
	// small British → American spelling map so both are matched against references
	spelling = map[string]string{
		"cancelled": "canceled", "centre": "center", "colour": "color", "favourite": "favorite",
		"organise": "organize", "organised": "organized", "travelling": "traveling",
		"programme": "program", "realise": "realize", "theatre": "theater", "practise": "practice",
		"okay": "ok", "behaviour": "behavior", "neighbour": "neighbor",
	}
	nonWord = regexp.MustCompile(`[^a-z0-9' ]+`)
	spaces  = regexp.MustCompile(`\s+`)
)

// Normalize turns an English sentence into a comparison key: lower-case,
// unified apostrophes, expanded contractions, no punctuation, single spaces.
func Normalize(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.NewReplacer("’", "'", "‘", "'", "`", "'", "´", "'", "“", "", "”", "", "\"", "").Replace(s)
	s = isContraction.ReplaceAllString(s, "$1 is")
	for _, c := range contractions {
		s = strings.ReplaceAll(s, c.from, c.to)
	}
	s = nonWord.ReplaceAllString(s, " ")
	words := strings.Fields(s)
	for i, w := range words {
		w = strings.Trim(w, "'")
		if v, ok := spelling[w]; ok {
			w = v
		}
		words[i] = w
	}
	return spaces.ReplaceAllString(strings.Join(words, " "), " ")
}

// Words counts words in a free-form answer.
func Words(s string) int {
	return len(strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && r != '\'' }))
}

// similarity is a word-level LCS ratio in [0,1], used only as an offline fallback.
func similarity(a, b string) float64 {
	x, y := strings.Fields(a), strings.Fields(b)
	if len(x) == 0 || len(y) == 0 {
		return 0
	}
	dp := make([][]int, len(x)+1)
	for i := range dp {
		dp[i] = make([]int, len(y)+1)
	}
	for i := 1; i <= len(x); i++ {
		for j := 1; j <= len(y); j++ {
			if x[i-1] == y[j-1] {
				dp[i][j] = dp[i-1][j-1] + 1
			} else {
				dp[i][j] = max(dp[i-1][j], dp[i][j-1])
			}
		}
	}
	return 2 * float64(dp[len(x)][len(y)]) / float64(len(x)+len(y))
}

func hasLatin(s string) bool {
	for _, r := range s {
		if r < unicode.MaxASCII && unicode.IsLetter(r) {
			return true
		}
	}
	return false
}
