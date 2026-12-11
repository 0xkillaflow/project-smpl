package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"inkling/server/internal/auth"
	"inkling/server/internal/llm"
	"inkling/server/internal/tts"
)

type Server struct {
	db        *pgxpool.Pool
	auth      *auth.Manager
	llm       *llm.Client
	staticDir string
	models    *modelStore  // файлы нейросетей для браузера (Whisper), см. models.go
	tts       *tts.Service // озвучка слов на сервере, см. tts.go
}

func New(db *pgxpool.Pool, staticDir string) *Server {
	return &Server{db: db, llm: llm.NewClient(), staticDir: staticDir}
}

func (s *Server) SetAuth(am *auth.Manager) { s.auth = am }

// UseTTS включает озвучку слов на сервере.
func (s *Server) UseTTS(svc *tts.Service) { s.tts = svc }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// public
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	if s.models != nil {
		// Без входа: воркер браузера качает файлы обычным fetch без токена, а модели и так публичные.
		mux.HandleFunc("GET /api/models/{path...}", s.handleModelFile)
	}

	// user
	user := func(p string, h http.HandlerFunc) { mux.Handle(p, s.requireAuth(h)) }
	user("GET /api/me", s.handleMe)
	user("PATCH /api/me", s.handleUpdateMe)
	user("POST /api/me/password", s.handleChangePassword)
	user("GET /api/me/profile", s.handleProfile)
	user("GET /api/tts", s.handleTTS) // озвучка слова: mp3 из постоянного кэша или свежий синтез, см. tts.go

	user("GET /api/topics", s.handleTopics)
	user("GET /api/topics/{slug}", s.handleTopic)
	user("GET /api/topics/{slug}/next", s.handleNext)
	user("POST /api/topics/{slug}/attempts", s.handleSubmit)
	user("GET /api/topics/{slug}/attempts", s.handleHistory)
	user("GET /api/topics/{slug}/stats", s.handleTopicStats)

	// игры (раздел «Игры»): см. games.go
	user("GET /api/games", s.handleGames)
	user("GET /api/games/{key}", s.handleGame)
	user("GET /api/games/{key}/words", s.handleGameWords)
	user("POST /api/games/{key}/sessions", s.handleSaveGameSession)
	user("GET /api/games/{key}/stats", s.handleGameStats)

	// admin
	admin := func(p string, h http.HandlerFunc) { mux.Handle(p, s.requireAuth(s.requireAdmin(h))) }
	admin("GET /api/admin/overview", s.handleAdminOverview)
	admin("GET /api/admin/settings", s.handleGetSettings)
	admin("PUT /api/admin/settings", s.handlePutSettings)
	admin("POST /api/admin/settings/test", s.handleTestSettings)
	admin("POST /api/admin/settings/models", s.handleListModels)
	admin("GET /api/admin/users", s.handleListUsers)
	admin("POST /api/admin/users", s.handleCreateUser)
	admin("PATCH /api/admin/users/{id}", s.handleUpdateUser)
	admin("DELETE /api/admin/users/{id}", s.handleDeleteUser)
	admin("GET /api/admin/topics", s.handleAdminTopics)
	admin("PUT /api/admin/topics/{id}", s.handleAdminUpdateTopic)
	admin("GET /api/admin/topics/{id}/exercises", s.handleAdminExercises)
	admin("POST /api/admin/topics/{id}/exercises", s.handleAdminCreateExercise)
	admin("PUT /api/admin/exercises/{id}", s.handleAdminUpdateExercise)
	admin("DELETE /api/admin/exercises/{id}", s.handleAdminDeleteExercise)
	admin("GET /api/admin/games/settings", s.handleAdminGetGameSettings)
	admin("PUT /api/admin/games/settings", s.handleAdminPutGameSettings)
	admin("GET /api/admin/tts", s.handleAdminGetTTS) // озвучка слов (Kokoro-82M), см. tts.go
	admin("PUT /api/admin/tts", s.handleAdminPutTTS)
	admin("GET /api/admin/tts/status", s.handleAdminTTSStatus)
	admin("DELETE /api/admin/tts/cache/stale", s.handleAdminRemoveStaleTTS)
	admin("GET /api/admin/words", s.handleAdminWords)
	admin("POST /api/admin/words", s.handleAdminCreateWord)
	admin("PUT /api/admin/words/{id}", s.handleAdminUpdateWord)
	admin("DELETE /api/admin/words/{id}", s.handleAdminDeleteWord)

	if s.staticDir != "" {
		mux.Handle("/", spaHandler(s.staticDir))
	}
	return logging(recoverer(mux))
}

// ---- middleware --------------------------------------------------------------

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := s.auth.Parse(auth.BearerToken(r))
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "Требуется вход")
			return
		}
		var active bool
		var role string
		err = s.db.QueryRow(r.Context(), `SELECT is_active, role FROM users WHERE id=$1`, c.UserID).Scan(&active, &role)
		if err != nil || !active {
			writeErr(w, http.StatusUnauthorized, "Аккаунт недоступен")
			return
		}
		next.ServeHTTP(w, r.WithContext(auth.WithIdentity(r.Context(), auth.Identity{UserID: c.UserID, Role: role})))
	})
}

func (s *Server) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, _ := auth.FromContext(r.Context())
		if id.Role != "admin" {
			writeErr(w, http.StatusForbidden, "Только для администратора")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(c int) { w.status = c; w.ResponseWriter.WriteHeader(c) }

func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(sw, r)
		if strings.HasPrefix(r.URL.Path, "/api/") {
			slog.Info("http", "method", r.Method, "path", r.URL.Path, "status", sw.status, "ms", time.Since(start).Milliseconds())
		}
	})
}

func recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				slog.Error("panic", "err", v, "stack", string(debug.Stack()))
				writeErr(w, 500, "Внутренняя ошибка")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func spaHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := filepath.Join(dir, filepath.Clean(r.URL.Path))
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		fs.ServeHTTP(w, r)
	})
}

// ---- helpers -----------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func (s *Server) fail(w http.ResponseWriter, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, 404, "Не найдено")
		return
	}
	slog.Error("handler", "err", err)
	writeErr(w, 500, "Внутренняя ошибка")
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	return dec.Decode(v)
}

func pathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil
}

func me(r *http.Request) auth.Identity {
	id, _ := auth.FromContext(r.Context())
	return id
}
