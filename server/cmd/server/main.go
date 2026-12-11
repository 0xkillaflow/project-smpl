package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"inkling/server/internal/api"
	"inkling/server/internal/auth"
	"inkling/server/internal/config"
	"inkling/server/internal/db"
	"inkling/server/internal/seed"
	_ "inkling/server/internal/trainer/questions" // registers the trainer
	"inkling/server/internal/tts"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, nil)))
	cfg := config.Load()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("db", "err", err)
		os.Exit(1)
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool); err != nil {
		slog.Error("migrate", "err", err)
		os.Exit(1)
	}
	if err := seed.Run(ctx, pool); err != nil {
		slog.Error("seed", "err", err)
		os.Exit(1)
	}

	srv := api.New(pool, cfg.StaticDir)
	srv.UseModels(cfg.ModelsDir)
	speech := tts.NewService(tts.NewKokoro(cfg.TTSURL, cfg.TTSAPIKey), tts.NewStore(cfg.TTSCacheDir))
	srv.UseTTS(speech)
	secret, err := api.Bootstrap(ctx, srv, cfg)
	if err != nil {
		slog.Error("bootstrap", "err", err)
		os.Exit(1)
	}
	srv.SetAuth(auth.NewManager(secret))

	httpSrv := &http.Server{Addr: cfg.Addr, Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		slog.Info("listening", "addr", cfg.Addr)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http", "err", err)
			stop()
		}
	}()
	// Модель распознавания — на сервер заранее, в фоне: первый запуск скачает ~270 МБ
	// с Hugging Face (Whisper base), дальше файлы уже лежат в MODELS_DIR и проверка занимает миллисекунды.
	go srv.PrefetchModels(ctx)
	// Озвучка: узнать версию движка и в фоне озвучить словарь тем, чего ещё нет в кэше.
	// Контейнер ещё не поднялся — предозвучка дождётся его сама.
	go func() {
		speech.Start(ctx)
		srv.StartPrewarm(ctx)
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutdown)
}
