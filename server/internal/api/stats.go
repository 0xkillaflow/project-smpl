package api

import (
	"context"
	"net/http"
	"time"

	"inkling/server/internal/trainer"
)

type skillValue struct {
	trainer.Skill
	Value   *float64 `json:"value"`
	Samples int      `json:"samples"`
}

// skillsFor returns radar axes averaged over the last `window` evaluated attempts.
// topicID == 0 means across all topics.
func (s *Server) skillsFor(ctx context.Context, uid, topicID int64, window int, info *trainer.Info) ([]skillValue, error) {
	rows, err := s.db.Query(ctx, `
		SELECT k, avg(v::numeric)::float8, count(*)
		FROM (SELECT skills FROM attempts
		      WHERE user_id=$1 AND ($2=0 OR topic_id=$2) AND skills IS NOT NULL AND NOT skipped
		      ORDER BY created_at DESC LIMIT $3) a,
		     jsonb_each_text(a.skills) AS kv(k, v)
		GROUP BY k`, uid, topicID, window)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	vals := map[string]skillValue{}
	for rows.Next() {
		var k string
		var v float64
		var n int
		if err := rows.Scan(&k, &v, &n); err != nil {
			return nil, err
		}
		vals[k] = skillValue{Value: &v, Samples: n}
	}
	out := []skillValue{}
	for _, sk := range trainer.LanguageSkills {
		x := vals[sk.Key]
		x.Skill = sk
		out = append(out, x)
	}
	// choice axis (e.g. question type recognition)
	choice := trainer.Skill{Key: "choice", Label: "Распознавание", Description: "Доля верно определённых типов/категорий"}
	if info != nil && info.ChoiceSkill.Key != "" {
		choice = info.ChoiceSkill
	}
	var acc *float64
	var n int
	err = s.db.QueryRow(ctx, `SELECT avg(CASE WHEN choice_correct THEN 10.0 ELSE 0.0 END)::float8, count(*)
		FROM (SELECT choice_correct FROM attempts WHERE user_id=$1 AND ($2=0 OR topic_id=$2) AND NOT skipped
		      ORDER BY created_at DESC LIMIT $3) a`, uid, topicID, window).Scan(&acc, &n)
	if err != nil {
		return nil, err
	}
	out = append(out, skillValue{Skill: choice, Value: acc, Samples: n})
	return out, nil
}

type totals struct {
	Attempts        int      `json:"attempts"`
	Skipped         int      `json:"skipped"`
	Correct         int      `json:"correct"`
	AnswerOK        int      `json:"answerOk"`
	ChoiceCorrect   int      `json:"choiceCorrect"`
	Accuracy        *float64 `json:"accuracy"`
	AvgScore        *float64 `json:"avgScore"`
	AvgScoreRecent  *float64 `json:"avgScoreRecent"`
	Today           int      `json:"today"`
	TodayCorrect    int      `json:"todayCorrect"`
	AvgDurationMs   *float64 `json:"avgDurationMs"`
	TotalDurationMs int64    `json:"totalDurationMs"`
	LLMChecked      int      `json:"llmChecked"`
	ReferenceHits   int      `json:"referenceHits"`
	UniqueExercises int      `json:"uniqueExercises"`
	TotalExercises  int      `json:"totalExercises"`
	// Laps = how many full rounds are done: the minimum number of times any enabled
	// sentence has been shown. Explains coverage of an endless, random practice.
	Laps          int `json:"laps"`
	CurrentStreak int `json:"currentStreak"`
	BestStreak    int `json:"bestStreak"`
	DailyGoal     int `json:"dailyGoal"`
}

func (s *Server) totalsFor(ctx context.Context, uid, topicID int64, tz string) (totals, error) {
	var t totals
	err := s.db.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE NOT skipped),
		       count(*) FILTER (WHERE skipped),
		       count(*) FILTER (WHERE is_correct),
		       count(*) FILTER (WHERE NOT skipped AND score >= $4),
		       count(*) FILTER (WHERE NOT skipped AND choice_correct),
		       round(avg(score)::numeric, 2)::float8,
		       count(*) FILTER (WHERE (created_at AT TIME ZONE $3)::date = (now() AT TIME ZONE $3)::date),
		       count(*) FILTER (WHERE is_correct AND (created_at AT TIME ZONE $3)::date = (now() AT TIME ZONE $3)::date),
		       avg(duration_ms) FILTER (WHERE NOT skipped AND duration_ms > 0)::float8,
		       coalesce(sum(duration_ms), 0),
		       count(*) FILTER (WHERE source IN ('llm','cache')),
		       count(*) FILTER (WHERE source = 'reference'),
		       count(DISTINCT exercise_id)
		FROM attempts WHERE user_id=$1 AND ($2=0 OR topic_id=$2)`, uid, topicID, tz, trainer.PassScore).
		Scan(&t.Attempts, &t.Skipped, &t.Correct, &t.AnswerOK, &t.ChoiceCorrect, &t.AvgScore, &t.Today, &t.TodayCorrect,
			&t.AvgDurationMs, &t.TotalDurationMs, &t.LLMChecked, &t.ReferenceHits, &t.UniqueExercises)
	if err != nil {
		return t, err
	}
	if t.Attempts > 0 {
		a := float64(t.Correct) / float64(t.Attempts)
		t.Accuracy = &a
	}
	_ = s.db.QueryRow(ctx, `SELECT round(avg(score)::numeric,2)::float8 FROM (SELECT score FROM attempts
		WHERE user_id=$1 AND ($2=0 OR topic_id=$2) AND NOT skipped ORDER BY created_at DESC LIMIT 20) x`, uid, topicID).Scan(&t.AvgScoreRecent)
	_ = s.db.QueryRow(ctx, `SELECT count(*) FROM exercises WHERE is_enabled AND ($1=0 OR topic_id=$1)`, topicID).Scan(&t.TotalExercises)
	_ = s.db.QueryRow(ctx, `SELECT coalesce(min(n), 0) FROM (
			SELECT count(a.id) n FROM exercises e
			LEFT JOIN attempts a ON a.exercise_id=e.id AND a.user_id=$1
			WHERE e.is_enabled AND ($2=0 OR e.topic_id=$2) GROUP BY e.id) x`, uid, topicID).Scan(&t.Laps)
	_ = s.db.QueryRow(ctx, `SELECT daily_goal FROM users WHERE id=$1`, uid).Scan(&t.DailyGoal)

	// streaks of consecutive correct answers (a skip or a mistake breaks it)
	rows, err := s.db.Query(ctx, `SELECT is_correct FROM attempts WHERE user_id=$1 AND ($2=0 OR topic_id=$2)
		ORDER BY created_at DESC LIMIT 5000`, uid, topicID)
	if err != nil {
		return t, err
	}
	defer rows.Close()
	cur, best, leading := 0, 0, true
	for rows.Next() {
		var ok bool
		if err := rows.Scan(&ok); err != nil {
			return t, err
		}
		if ok {
			cur++
			best = max(best, cur)
		} else {
			if leading {
				t.CurrentStreak = cur
			}
			leading = false
			cur = 0
		}
	}
	if leading {
		t.CurrentStreak = cur
	}
	t.BestStreak = best
	return t, nil
}

func tzParam(r *http.Request) string {
	tz := r.URL.Query().Get("tz")
	if tz == "" {
		return "UTC"
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return "UTC"
	}
	return tz
}

func (s *Server) handleTopicStats(w http.ResponseWriter, r *http.Request) {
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
	info := tr.Info()
	tz := tzParam(r)

	tot, err := s.totalsFor(ctx, uid, t.ID, tz)
	if err != nil {
		s.fail(w, err)
		return
	}
	skills, err := s.skillsFor(ctx, uid, t.ID, 50, &info)
	if err != nil {
		s.fail(w, err)
		return
	}

	// per category (e.g. question type)
	type catStat struct {
		trainer.Category
		Attempts      int      `json:"attempts"`
		Correct       int      `json:"correct"`
		ChoiceCorrect int      `json:"choiceCorrect"`
		AvgScore      *float64 `json:"avgScore"`
	}
	byCat := map[string]*catStat{}
	cats := []*catStat{}
	for _, c := range info.Categories {
		cs := &catStat{Category: c}
		byCat[c.Key] = cs
		cats = append(cats, cs)
	}
	rows, err := s.db.Query(ctx, `SELECT category, count(*), count(*) FILTER (WHERE is_correct),
			count(*) FILTER (WHERE choice_correct), round(avg(score)::numeric,1)::float8
		FROM attempts WHERE user_id=$1 AND topic_id=$2 AND NOT skipped GROUP BY category`, uid, t.ID)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var k string
		var x catStat
		if err := rows.Scan(&k, &x.Attempts, &x.Correct, &x.ChoiceCorrect, &x.AvgScore); err != nil {
			rows.Close()
			s.fail(w, err)
			return
		}
		if c, ok := byCat[k]; ok {
			c.Attempts, c.Correct, c.ChoiceCorrect, c.AvgScore = x.Attempts, x.Correct, x.ChoiceCorrect, x.AvgScore
		}
	}
	rows.Close()

	// recent scores (oldest → newest) for the sparkline
	type point struct {
		Score   *int      `json:"score"`
		Correct bool      `json:"correct"`
		Skipped bool      `json:"skipped"`
		At      time.Time `json:"at"`
	}
	recent := []point{}
	rows, err = s.db.Query(ctx, `SELECT score, is_correct, skipped, created_at FROM (
		SELECT * FROM attempts WHERE user_id=$1 AND topic_id=$2 ORDER BY created_at DESC LIMIT 40) x ORDER BY created_at`, uid, t.ID)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var p point
		if err := rows.Scan(&p.Score, &p.Correct, &p.Skipped, &p.At); err != nil {
			rows.Close()
			s.fail(w, err)
			return
		}
		recent = append(recent, p)
	}
	rows.Close()

	// score distribution 1..10
	dist := make([]int, 10)
	rows, err = s.db.Query(ctx, `SELECT score, count(*) FROM attempts WHERE user_id=$1 AND topic_id=$2 AND score IS NOT NULL GROUP BY score`, uid, t.ID)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var sc, n int
		if rows.Scan(&sc, &n) == nil && sc >= 1 && sc <= 10 {
			dist[sc-1] = n
		}
	}
	rows.Close()

	// most frequent error tags (last 100 attempts)
	type tagCount struct {
		Tag   string `json:"tag"`
		Count int    `json:"count"`
	}
	errTags := []tagCount{}
	rows, err = s.db.Query(ctx, `SELECT e->>'tag', count(*) FROM (
			SELECT errors FROM attempts WHERE user_id=$1 AND topic_id=$2 ORDER BY created_at DESC LIMIT 100) a,
			jsonb_array_elements(a.errors) e
		GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, uid, t.ID)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x tagCount
		if rows.Scan(&x.Tag, &x.Count) == nil {
			errTags = append(errTags, x)
		}
	}
	rows.Close()

	// category confusions: expected → selected
	type confusion struct {
		Expected string `json:"expected"`
		Selected string `json:"selected"`
		Count    int    `json:"count"`
	}
	conf := []confusion{}
	rows, err = s.db.Query(ctx, `SELECT category, selected, count(*) FROM attempts
		WHERE user_id=$1 AND topic_id=$2 AND NOT skipped AND NOT choice_correct AND selected<>''
		GROUP BY 1,2 ORDER BY 3 DESC LIMIT 5`, uid, t.ID)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x confusion
		if rows.Scan(&x.Expected, &x.Selected, &x.Count) == nil {
			conf = append(conf, x)
		}
	}
	rows.Close()

	writeJSON(w, 200, map[string]any{
		"totals": tot, "skills": skills, "categories": cats, "recent": recent,
		"distribution": dist, "errorTags": errTags, "confusions": conf,
	})
}

func (s *Server) handleProfile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	uid := me(r).UserID
	tz := tzParam(r)

	u, err := scanUser(s.db.QueryRow(ctx, `SELECT `+userCols+` FROM users WHERE id=$1`, uid))
	if err != nil {
		s.fail(w, err)
		return
	}
	tot, err := s.totalsFor(ctx, uid, 0, tz)
	if err != nil {
		s.fail(w, err)
		return
	}
	skills, err := s.skillsFor(ctx, uid, 0, 100, nil)
	if err != nil {
		s.fail(w, err)
		return
	}

	// heatmap: per local day for the last 53 weeks.
	// Активность = ответы в темах + слова в играх (actCTE), чтобы карта, серии дней
	// и распределение по часам учитывали и игры. avgScore — только по темам
	// (у игр нет оценки 1–10), games — сколько из count пришлось на игры.
	type day struct {
		Date     string   `json:"date"`
		Count    int      `json:"count"`
		Correct  int      `json:"correct"`
		Games    int      `json:"games"`
		AvgScore *float64 `json:"avgScore"`
		Minutes  float64  `json:"minutes"`
	}
	days := []day{}
	rows, err := s.db.Query(ctx, actCTE+`
		SELECT to_char((at AT TIME ZONE $2)::date, 'YYYY-MM-DD'), sum(n)::int, sum(ok)::int, sum(game)::int,
		       round(avg(score)::numeric,1)::float8, round(sum(dur)/60000.0, 1)::float8
		FROM act WHERE at > now() - interval '380 days'
		GROUP BY 1 HAVING sum(n) > 0 ORDER BY 1`, uid, tz)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var d day
		if err := rows.Scan(&d.Date, &d.Count, &d.Correct, &d.Games, &d.AvgScore, &d.Minutes); err != nil {
			rows.Close()
			s.fail(w, err)
			return
		}
		days = append(days, d)
	}
	rows.Close()

	// day streaks (all time)
	var allDays []time.Time
	rows, err = s.db.Query(ctx, actCTE+`SELECT DISTINCT (at AT TIME ZONE $2)::date d FROM act WHERE n > 0 ORDER BY d`, uid, tz)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var d time.Time
		if rows.Scan(&d) == nil {
			allDays = append(allDays, d)
		}
	}
	rows.Close()
	loc, _ := time.LoadLocation(tz)
	curDay, bestDay := dayStreaks(allDays, time.Now().In(loc))

	// hour-of-day and weekday distribution
	hours := make([]int, 24)
	weekdays := make([]int, 7) // 0 = Monday
	rows, err = s.db.Query(ctx, actCTE+`SELECT extract(hour FROM at AT TIME ZONE $2)::int, extract(isodow FROM at AT TIME ZONE $2)::int, sum(n)::int
		FROM act WHERE n > 0 GROUP BY 1,2`, uid, tz)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var h, wd, n int
		if rows.Scan(&h, &wd, &n) == nil {
			hours[h] += n
			weekdays[wd-1] += n
		}
	}
	rows.Close()

	// per-topic summary
	type topicSum struct {
		Slug     string     `json:"slug"`
		Title    string     `json:"title"`
		Emoji    string     `json:"emoji"`
		Attempts int        `json:"attempts"`
		Correct  int        `json:"correct"`
		AvgScore *float64   `json:"avgScore"`
		LastAt   *time.Time `json:"lastAt"`
	}
	tsum := []topicSum{}
	rows, err = s.db.Query(ctx, `SELECT t.slug, t.title, t.emoji, count(a.id) FILTER (WHERE NOT a.skipped),
			count(a.id) FILTER (WHERE a.is_correct), round(avg(a.score)::numeric,1)::float8, max(a.created_at)
		FROM topics t LEFT JOIN attempts a ON a.topic_id=t.id AND a.user_id=$1
		WHERE t.is_enabled GROUP BY t.id ORDER BY t.position`, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	for rows.Next() {
		var x topicSum
		if rows.Scan(&x.Slug, &x.Title, &x.Emoji, &x.Attempts, &x.Correct, &x.AvgScore, &x.LastAt) == nil {
			tsum = append(tsum, x)
		}
	}
	rows.Close()

	var firstAt *time.Time
	var activeDays int
	var gameMs int64
	_ = s.db.QueryRow(ctx, actCTE+`SELECT min(at), count(DISTINCT (at AT TIME ZONE $2)::date), coalesce(sum(dur) FILTER (WHERE n=0),0)::bigint
		FROM act`, uid, tz).Scan(&firstAt, &activeDays, &gameMs)

	gsum, err := s.gameSummaries(ctx, uid)
	if err != nil {
		s.fail(w, err)
		return
	}

	writeJSON(w, 200, map[string]any{
		"user": u, "totals": tot, "skills": skills, "heatmap": days,
		"dayStreak": curDay, "bestDayStreak": bestDay, "activeDays": activeDays, "firstAttemptAt": firstAt,
		"hours": hours, "weekdays": weekdays, "topics": tsum,
		"games": gsum, "gameDurationMs": gameMs,
	})
}

// actCTE — единая лента активности пользователя ($1) для профиля:
//   - ответы в темах (n=1, ok — верно, score, dur — время ответа);
//   - слова в играх (n=1, ok — сбито, game=1);
//   - партии игр (n=0): только чтобы учесть их длительность в минутах.
const actCTE = `WITH act AS (
	SELECT created_at AS at, 1 AS n, is_correct::int AS ok, 0 AS game, score::float8 AS score, duration_ms::bigint AS dur
	FROM attempts WHERE user_id=$1
	UNION ALL
	SELECT created_at, 1, hit::int, 1, NULL, 0 FROM game_events WHERE user_id=$1
	UNION ALL
	SELECT started_at, 0, 0, 0, NULL, duration_ms::bigint FROM game_sessions WHERE user_id=$1
) `

// dayStreaks: current streak counts today or yesterday as still alive.
func dayStreaks(days []time.Time, now time.Time) (int, int) {
	if len(days) == 0 {
		return 0, 0
	}
	best, run := 1, 1
	for i := 1; i < len(days); i++ {
		if days[i].Sub(days[i-1]) == 24*time.Hour {
			run++
		} else {
			run = 1
		}
		best = max(best, run)
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	last := days[len(days)-1]
	gap := today.Sub(time.Date(last.Year(), last.Month(), last.Day(), 0, 0, 0, 0, time.UTC))
	if gap > 24*time.Hour {
		return 0, best
	}
	return run, best
}
