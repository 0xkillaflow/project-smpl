package tts

// Предозвучка: сервер в фоне озвучивает весь словарь игр текущими голосами и скоростями,
// чтобы даже первое слово у первого ученика звучало сразу, без ожидания синтеза.
// Готовые клипы пропускаются (проверка — один stat), так что повторный запуск после
// рестарта или правки слова дешёвый: синтезируется только то, чего в кэше нет.

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// PrewarmStatus — прогресс для админки.
type PrewarmStatus struct {
	Running     bool   `json:"running"`
	Total       int    `json:"total"`
	Done        int    `json:"done"`        // готово (в т. ч. уже лежало в кэше)
	Synthesized int    `json:"synthesized"` // из них синтезировано в этот проход
	Failed      int    `json:"failed"`
	Error       string `json:"error"`
}

type prewarm struct {
	mu     sync.Mutex
	st     PrewarmStatus
	cancel context.CancelFunc
	gen    int
}

func (p *prewarm) status() PrewarmStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.st
}

func (p *prewarm) update(gen int, f func(*PrewarmStatus)) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if gen == p.gen { // отменённый проход уже не пишет в статус нового
		f(&p.st)
	}
}

const (
	// Сервер озвучки лежит — ждём его и пробуем снова.
	downRetry = 15 * time.Second
	// Подряд столько ошибок не по сети — пауза, чтобы не долбить контейнер.
	failBurst = 5
	failPause = 30 * time.Second
)

// Prewarm запускает фоновую озвучку items вместо идущей (новые настройки — новый список).
func (s *Service) Prewarm(items []Params) {
	ctx, cancel := context.WithCancel(context.Background())
	s.pw.mu.Lock()
	if s.pw.cancel != nil {
		s.pw.cancel()
	}
	s.pw.cancel = cancel
	s.pw.gen++
	gen := s.pw.gen
	s.pw.st = PrewarmStatus{Running: len(items) > 0, Total: len(items)}
	s.pw.mu.Unlock()
	if len(items) > 0 {
		go s.prewarm(ctx, gen, items)
	}
}

func (s *Service) prewarm(ctx context.Context, gen int, items []Params) {
	start := time.Now()
	synthesized, failed, streak := 0, 0, 0
	defer func() {
		s.pw.update(gen, func(st *PrewarmStatus) { st.Running = false })
		if ctx.Err() == nil {
			slog.Info("tts: словарь озвучен", "clips", len(items), "synthesized", synthesized, "failed", failed, "s", int(time.Since(start).Seconds()))
		}
	}()
	for i := 0; i < len(items); {
		if ctx.Err() != nil {
			return
		}
		// background: живые запросы учеников идут вперёд; ctx.Done() — отмена прохода.
		_, fresh, err := s.clip(ctx, items[i], true, ctx.Done())
		switch {
		case err == nil:
			streak = 0
			i++
			if fresh {
				synthesized++
			}
			s.pw.update(gen, func(st *PrewarmStatus) { st.Done, st.Synthesized, st.Error = i, synthesized, "" })
		case ctx.Err() != nil:
			return
		case errors.Is(err, ErrUnavailable):
			// Не пропускаем слово: сервер озвучки поднимется — продолжим с него же.
			s.pw.update(gen, func(st *PrewarmStatus) {
				st.Error = "Сервер озвучки недоступен — продолжу, когда он заработает"
			})
			if !sleep(ctx, downRetry) {
				return
			}
		default:
			failed++
			streak++
			i++
			slog.Warn("tts: предозвучка — слово не озвучилось", "text", items[i-1].Text, "voice", items[i-1].VoiceSpec(), "err", err)
			s.pw.update(gen, func(st *PrewarmStatus) { st.Done = i; st.Failed = failed; st.Error = err.Error() })
			if streak >= failBurst && !sleep(ctx, failPause) {
				return
			}
		}
	}
}

func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
