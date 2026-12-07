package api

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"inkling/server/internal/auth"
	"inkling/server/internal/config"
)

type userDTO struct {
	ID                 int64      `json:"id"`
	Username           string     `json:"username"`
	DisplayName        string     `json:"displayName"`
	Role               string     `json:"role"`
	IsActive           bool       `json:"isActive"`
	MustChangePassword bool       `json:"mustChangePassword"`
	DailyGoal          int        `json:"dailyGoal"`
	CreatedAt          time.Time  `json:"createdAt"`
	LastLoginAt        *time.Time `json:"lastLoginAt"`
	LoginCount         int        `json:"loginCount"`
}

const userCols = `id, username, display_name, role, is_active, must_change_password, daily_goal, created_at, last_login_at, login_count`

func scanUser(row interface{ Scan(...any) error }) (userDTO, error) {
	var u userDTO
	err := row.Scan(&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive, &u.MustChangePassword, &u.DailyGoal, &u.CreatedAt, &u.LastLoginAt, &u.LoginCount)
	return u, err
}

// Bootstrap makes sure a JWT secret and at least one admin exist.
func Bootstrap(ctx context.Context, s *Server, cfg config.Config) (string, error) {
	secret := cfg.JWTSecret
	if secret == "" {
		v, ok, err := s.getSetting(ctx, "jwt_secret")
		if err != nil {
			return "", err
		}
		if !ok {
			v = config.RandomHex(32)
			if err := s.setSetting(ctx, "jwt_secret", v); err != nil {
				return "", err
			}
		}
		secret = v
	}

	var admins int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM users WHERE role='admin'`).Scan(&admins); err != nil {
		return "", err
	}
	if admins == 0 {
		pass := cfg.AdminPassword
		if pass == "" {
			pass = config.RandomHex(6)
		}
		hash, err := auth.HashPassword(pass)
		if err != nil {
			return "", err
		}
		if _, err := s.db.Exec(ctx, `INSERT INTO users (username, display_name, password_hash, role, must_change_password)
			VALUES ($1, 'Администратор', $2, 'admin', $3)`, cfg.AdminUsername, hash, cfg.AdminPassword == ""); err != nil {
			return "", err
		}
		banner := fmt.Sprintf("\n================ FIRST RUN ================\n  Admin account created\n  login:    %s\n  password: %s\n  (also saved to %s)\n===========================================\n",
			cfg.AdminUsername, pass, cfg.CredsFile)
		fmt.Fprint(os.Stderr, banner)
		if err := os.WriteFile(cfg.CredsFile, []byte(fmt.Sprintf("login: %s\npassword: %s\n", cfg.AdminUsername, pass)), 0o600); err != nil {
			slog.Warn("could not write admin credentials file", "err", err)
		}
	}
	return secret, nil
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var in struct{ Username, Password string }
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	var id int64
	var hash, role string
	var active bool
	err := s.db.QueryRow(r.Context(), `SELECT id, password_hash, role, is_active FROM users WHERE lower(username)=lower($1)`,
		strings.TrimSpace(in.Username)).Scan(&id, &hash, &role, &active)
	if err != nil || !auth.CheckPassword(hash, in.Password) {
		time.Sleep(300 * time.Millisecond)
		writeErr(w, 401, "Неверный логин или пароль")
		return
	}
	if !active {
		writeErr(w, 403, "Аккаунт отключён администратором")
		return
	}
	token, err := s.auth.Issue(id, role)
	if err != nil {
		s.fail(w, err)
		return
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if f := r.Header.Get("X-Forwarded-For"); f != "" {
		ip = strings.TrimSpace(strings.Split(f, ",")[0])
	}
	_, _ = s.db.Exec(r.Context(), `UPDATE users SET last_login_at=now(), login_count=login_count+1 WHERE id=$1`, id)
	_, _ = s.db.Exec(r.Context(), `INSERT INTO login_events (user_id, ip, user_agent) VALUES ($1,$2,$3)`, id, ip, r.UserAgent())
	u, err := scanUser(s.db.QueryRow(r.Context(), `SELECT `+userCols+` FROM users WHERE id=$1`, id))
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"token": token, "user": u})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	u, err := scanUser(s.db.QueryRow(r.Context(), `SELECT `+userCols+` FROM users WHERE id=$1`, me(r).UserID))
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, u)
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	var in struct {
		DisplayName *string `json:"displayName"`
		DailyGoal   *int    `json:"dailyGoal"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	if in.DisplayName != nil {
		_, _ = s.db.Exec(r.Context(), `UPDATE users SET display_name=$2 WHERE id=$1`, me(r).UserID, strings.TrimSpace(*in.DisplayName))
	}
	if in.DailyGoal != nil && *in.DailyGoal >= 1 && *in.DailyGoal <= 500 {
		_, _ = s.db.Exec(r.Context(), `UPDATE users SET daily_goal=$2 WHERE id=$1`, me(r).UserID, *in.DailyGoal)
	}
	s.handleMe(w, r)
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Current string `json:"current"`
		Next    string `json:"next"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	if len([]rune(in.Next)) < 8 {
		writeErr(w, 400, "Новый пароль — минимум 8 символов")
		return
	}
	var hash string
	if err := s.db.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id=$1`, me(r).UserID).Scan(&hash); err != nil {
		s.fail(w, err)
		return
	}
	if !auth.CheckPassword(hash, in.Current) {
		writeErr(w, 400, "Текущий пароль неверен")
		return
	}
	nh, err := auth.HashPassword(in.Next)
	if err != nil {
		s.fail(w, err)
		return
	}
	_, err = s.db.Exec(r.Context(), `UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1`, me(r).UserID, nh)
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---- admin: users --------------------------------------------------------------

var usernameRe = regexp.MustCompile(`^[a-zA-Z0-9_.\-]{3,32}$`)

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(r.Context(), `
		SELECT `+prefixed("u", userCols)+`,
		       coalesce(a.attempts,0), coalesce(a.correct,0), a.avg_score, a.last_at
		FROM users u
		LEFT JOIN LATERAL (
			SELECT count(*) attempts, count(*) FILTER (WHERE is_correct) correct,
			       round(avg(score)::numeric,1)::float8 avg_score, max(created_at) last_at
			FROM attempts WHERE user_id=u.id AND NOT skipped
		) a ON true
		ORDER BY u.id`)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	type row struct {
		userDTO
		Attempts   int        `json:"attempts"`
		Correct    int        `json:"correct"`
		AvgScore   *float64   `json:"avgScore"`
		LastActive *time.Time `json:"lastActive"`
	}
	out := []row{}
	for rows.Next() {
		var x row
		u := &x.userDTO
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive, &u.MustChangePassword, &u.DailyGoal,
			&u.CreatedAt, &u.LastLoginAt, &u.LoginCount, &x.Attempts, &x.Correct, &x.AvgScore, &x.LastActive); err != nil {
			s.fail(w, err)
			return
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
}

func prefixed(p, cols string) string {
	parts := strings.Split(cols, ",")
	for i, c := range parts {
		parts[i] = p + "." + strings.TrimSpace(c)
	}
	return strings.Join(parts, ", ")
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		Password    string `json:"password"`
		Role        string `json:"role"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	if !usernameRe.MatchString(in.Username) {
		writeErr(w, 400, "Логин: 3–32 символа, латиница, цифры, _ . -")
		return
	}
	if in.Role != "admin" {
		in.Role = "user"
	}
	generated := ""
	if in.Password == "" {
		in.Password = config.RandomHex(5)
		generated = in.Password
	}
	if len([]rune(in.Password)) < 6 {
		writeErr(w, 400, "Пароль — минимум 6 символов")
		return
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		s.fail(w, err)
		return
	}
	u, err := scanUser(s.db.QueryRow(r.Context(), `INSERT INTO users (username, display_name, password_hash, role)
		VALUES ($1,$2,$3,$4) RETURNING `+userCols, in.Username, strings.TrimSpace(in.DisplayName), hash, in.Role))
	if err != nil {
		if strings.Contains(err.Error(), "duplicate") {
			writeErr(w, 409, "Такой логин уже существует")
			return
		}
		s.fail(w, err)
		return
	}
	writeJSON(w, 201, map[string]any{"user": u, "password": in.Password, "generated": generated != ""})
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok {
		writeErr(w, 400, "Некорректный id")
		return
	}
	var in struct {
		DisplayName   *string `json:"displayName"`
		Role          *string `json:"role"`
		IsActive      *bool   `json:"isActive"`
		ResetPassword bool    `json:"resetPassword"`
		Password      string  `json:"password"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, 400, "Некорректные данные")
		return
	}
	self := id == me(r).UserID
	if self && ((in.IsActive != nil && !*in.IsActive) || (in.Role != nil && *in.Role != "admin")) {
		writeErr(w, 400, "Нельзя отключить или понизить самого себя")
		return
	}
	ctx := r.Context()
	if in.DisplayName != nil {
		_, _ = s.db.Exec(ctx, `UPDATE users SET display_name=$2 WHERE id=$1`, id, strings.TrimSpace(*in.DisplayName))
	}
	if in.Role != nil && (*in.Role == "admin" || *in.Role == "user") {
		_, _ = s.db.Exec(ctx, `UPDATE users SET role=$2 WHERE id=$1`, id, *in.Role)
	}
	if in.IsActive != nil {
		_, _ = s.db.Exec(ctx, `UPDATE users SET is_active=$2 WHERE id=$1`, id, *in.IsActive)
	}
	resp := map[string]any{}
	if in.ResetPassword {
		pass := in.Password
		if pass == "" {
			pass = config.RandomHex(5)
		}
		hash, err := auth.HashPassword(pass)
		if err != nil {
			s.fail(w, err)
			return
		}
		_, _ = s.db.Exec(ctx, `UPDATE users SET password_hash=$2, must_change_password=true WHERE id=$1`, id, hash)
		resp["password"] = pass
	}
	u, err := scanUser(s.db.QueryRow(ctx, `SELECT `+userCols+` FROM users WHERE id=$1`, id))
	if err != nil {
		s.fail(w, err)
		return
	}
	resp["user"] = u
	writeJSON(w, 200, resp)
}

func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r)
	if !ok || id == me(r).UserID {
		writeErr(w, 400, "Нельзя удалить самого себя")
		return
	}
	if _, err := s.db.Exec(r.Context(), `DELETE FROM users WHERE id=$1`, id); err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
