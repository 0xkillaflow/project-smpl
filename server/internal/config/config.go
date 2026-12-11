package config

import (
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"os"
)

type Config struct {
	Addr          string
	DatabaseURL   string
	JWTSecret     string
	StaticDir     string // optional: serve built Angular app from here
	AdminUsername string
	AdminPassword string // optional: fixed password for the first admin
	CredsFile     string // where to write generated admin credentials
	ModelsDir     string // local copy of neural-net files served to browsers (Whisper)
	// Озвучка слов: контейнер Kokoro-FastAPI (docker-compose.yml, сервис tts) и постоянный
	// кэш готовых клипов. Кэш — единственное, что нельзя потерять без затрат: синтез заново
	// займёт часы процессорного времени, поэтому на проде TTS_CACHE_DIR — на постоянном диске.
	TTSURL      string
	TTSAPIKey   string // если в контейнере задан API_KEYS
	TTSCacheDir string
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func Load() Config {
	c := Config{
		Addr:          env("ADDR", ":8080"),
		DatabaseURL:   env("DATABASE_URL", "postgres://inkling:inkling@localhost:5432/inkling?sslmode=disable"),
		JWTSecret:     os.Getenv("JWT_SECRET"),
		StaticDir:     os.Getenv("STATIC_DIR"),
		AdminUsername: env("ADMIN_USERNAME", "admin"),
		AdminPassword: os.Getenv("ADMIN_PASSWORD"),
		CredsFile:     env("ADMIN_CREDENTIALS_FILE", "admin-credentials.txt"),
		ModelsDir:     env("MODELS_DIR", "models"),
		TTSURL:        env("TTS_URL", "http://localhost:8880"),
		TTSAPIKey:     os.Getenv("TTS_API_KEY"),
		TTSCacheDir:   env("TTS_CACHE_DIR", "tts-cache"),
	}
	return c
}

func RandomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		slog.Error("rand", "err", err)
		os.Exit(1)
	}
	return hex.EncodeToString(b)
}
