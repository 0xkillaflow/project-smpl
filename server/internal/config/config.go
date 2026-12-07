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
