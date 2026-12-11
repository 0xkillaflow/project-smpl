package tts

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"sync"
	"sync/atomic"
	"time"
)

// pipelineRev — ревизия нашей обработки (формат, нормализация текста, запись смеси голосов).
// Меняется она — меняется звук, поэтому ревизия входит в имя каталога кэша вместе с версией
// движка: после её увеличения клипы синтезируются заново, а старые видны в админке как устаревшие.
const pipelineRev = "r1"

const (
	// Kokoro-FastAPI синтезирует строго по одному запросу; второй слот — чтобы следующий
	// запрос уже ждал у него, пока кодируется mp3 предыдущего.
	maxParallel = 2
	// Синтез слова — доли секунды, фразы — секунды; минута — заведомо зависание.
	synthTimeout = time.Minute
	// Живой запрос (ученик ждёт слово) может постоять в очереди за другими учениками,
	// но не бесконечно: не дождался — слово полетит без звука, а клип всё равно доделается в кэш.
	liveTimeout = 2 * time.Minute
	// Как часто переспрашивать версию движка перед синтезом: контейнер могли обновить,
	// и тогда новый звук должен лечь в новый каталог, а не смешаться со старым.
	probeEvery = 10 * time.Second
)

// Service — озвучка с постоянным кэшем: готовый клип отдаётся с диска, новый синтезируется
// в контейнере Kokoro один раз — сколько бы учеников ни попросили его одновременно.
type Service struct {
	kokoro *Kokoro
	store  *Store

	mu       sync.Mutex
	engine   string // каталог кэша текущей версии движка; "" — движок ещё ни разу не ответил
	probedAt time.Time
	probeErr error
	flights  map[string]*flight

	slots chan struct{}
	live  atomic.Int32 // живых (не фоновых) синтезов в очереди и в работе — фоновые им уступают

	pw prewarm
}

// flight — один синтез, которого могут ждать несколько запросов.
type flight struct {
	done   chan struct{}
	path   string
	err    error
	urgent atomic.Bool // его ждёт ученик — идёт вперёд фоновой предозвучки
}

func NewService(kokoro *Kokoro, store *Store) *Service {
	s := &Service{kokoro: kokoro, store: store, flights: map[string]*flight{}, slots: make(chan struct{}, maxParallel)}
	// Версия, с которой работали в прошлый раз: готовые клипы отдаются, даже если контейнер
	// озвучки сейчас не запущен.
	s.engine = store.LoadEngine()
	return s
}

// Engine — текущая версия движка (каталог кэша).
func (s *Service) Engine() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.engine
}

// Start узнаёт версию движка при старте сервера — в фоне, чтобы не задерживать запуск.
func (s *Service) Start(ctx context.Context) {
	if _, err := s.probe(ctx, true); err != nil {
		slog.Warn("tts: сервер озвучки не отвечает — готовые клипы отдаются из кэша, новые подождут его", "url", s.kokoro.URL(), "err", err)
	}
}

var unsafeRe = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func engineName(version string) string {
	return "kokoro-fastapi-" + unsafeRe.ReplaceAllString(version, "_") + "." + pipelineRev
}

// probe спрашивает версию движка (не чаще probeEvery, если force не задан).
func (s *Service) probe(ctx context.Context, force bool) (string, error) {
	s.mu.Lock()
	if !force && time.Since(s.probedAt) < probeEvery {
		e, err := s.engine, s.probeErr
		s.mu.Unlock()
		if err == nil && e == "" {
			err = ErrUnavailable
		}
		return e, err
	}
	s.mu.Unlock()

	pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	v, err := s.kokoro.Version(pctx)

	s.mu.Lock()
	defer s.mu.Unlock()
	s.probedAt, s.probeErr = time.Now(), err
	if err != nil {
		return s.engine, err
	}
	if e := engineName(v); e != s.engine {
		if s.engine != "" {
			slog.Info("tts: сменилась версия движка — новые клипы пойдут в новый каталог", "was", s.engine, "now", e)
		}
		s.engine = e
		if err := s.store.SaveEngine(e); err != nil {
			slog.Warn("tts: не сохранил версию движка", "err", err)
		}
	}
	return s.engine, nil
}

// markDown — синтез упал по сети: следующий запрос сначала переспросит версию
// (контейнер мог перезапуститься уже другим образом).
func (s *Service) markDown(err error) {
	s.mu.Lock()
	s.probedAt, s.probeErr = time.Time{}, err
	s.mu.Unlock()
}

// Clip возвращает путь к клипу на диске, при необходимости синтезируя его (ученик ждёт —
// вперёд фоновой предозвучки).
func (s *Service) Clip(ctx context.Context, p Params) (string, error) {
	path, _, err := s.clip(ctx, p, false, nil)
	return path, err
}

// clip — общая часть живого запроса и предозвучки; fresh — клипа не было, его синтезировали.
func (s *Service) clip(ctx context.Context, p Params, background bool, stop <-chan struct{}) (path string, fresh bool, err error) {
	key := p.Key()
	if e := s.Engine(); e != "" {
		if path, ok := s.store.Get(e, key); ok {
			return path, false, nil
		}
	}
	engine, err := s.probe(ctx, false)
	if err != nil {
		return "", false, err
	}
	if path, ok := s.store.Get(engine, key); ok {
		return path, false, nil
	}

	id := engine + "/" + key
	s.mu.Lock()
	f := s.flights[id]
	if f == nil {
		f = &flight{done: make(chan struct{})}
		s.flights[id] = f
		if !background {
			s.urgent(f)
		}
		go s.run(id, f, engine, key, p, stop)
	} else if !background {
		s.urgent(f) // слово уже озвучивалось в фоне, а теперь его ждёт ученик — вперёд очереди
	}
	s.mu.Unlock()

	if !background {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, liveTimeout)
		defer cancel()
	}
	select {
	case <-f.done:
		return f.path, true, f.err
	case <-ctx.Done():
		return "", false, ctx.Err()
	}
}

func (s *Service) urgent(f *flight) {
	if f.urgent.CompareAndSwap(false, true) {
		s.live.Add(1)
	}
}

func (s *Service) run(id string, f *flight, engine, key string, p Params, stop <-chan struct{}) {
	// Синтез живёт дольше запроса, который его начал: ученик мог уйти, а клип пригодится.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer func() {
		if f.urgent.Load() {
			s.live.Add(-1)
		}
		s.mu.Lock()
		delete(s.flights, id)
		s.mu.Unlock()
		close(f.done)
	}()
	if stop != nil {
		go func() {
			select {
			case <-stop:
				if !f.urgent.Load() { // предозвучку отменили, но слово ждёт ученик — доделываем
					cancel()
				}
			case <-ctx.Done():
			}
		}()
	}
	if f.err = s.acquire(ctx, f); f.err != nil {
		return
	}
	defer func() { <-s.slots }()

	sctx, scancel := context.WithTimeout(ctx, synthTimeout)
	defer scancel()
	start := time.Now()
	data, err := s.kokoro.Speech(sctx, p.Text, p.VoiceSpec(), p.Speed)
	if err != nil {
		if errors.Is(err, ErrUnavailable) {
			s.markDown(err)
		}
		if errors.Is(err, context.DeadlineExceeded) {
			err = fmt.Errorf("сервер озвучки не ответил за %v", synthTimeout)
		}
		f.err = err
		return
	}
	f.path, f.err = s.store.Put(engine, key, data)
	if f.err == nil {
		slog.Debug("tts: синтез", "text", p.Text, "voice", p.VoiceSpec(), "speed", p.Speed, "ms", time.Since(start).Milliseconds(), "bytes", len(data))
	}
}

// acquire занимает слот синтеза. Живые запросы ждут слот напрямую; фоновые берут его,
// только когда живых в очереди нет, и проверяют это раз в 50 мс.
func (s *Service) acquire(ctx context.Context, f *flight) error {
	t := time.NewTicker(50 * time.Millisecond)
	defer t.Stop()
	for {
		if f.urgent.Load() {
			select {
			case s.slots <- struct{}{}:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		if s.live.Load() == 0 {
			select {
			case s.slots <- struct{}{}:
				return nil
			default:
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	}
}

// ---- состояние для админки ------------------------------------------------------

// Status — что показывает админка.
type Status struct {
	URL       string        `json:"url"`
	Available bool          `json:"available"`
	Error     string        `json:"error"`
	Engine    string        `json:"engine"`
	Cache     CacheStatus   `json:"cache"`
	Prewarm   PrewarmStatus `json:"prewarm"`
}

type CacheStatus struct {
	Dir      string        `json:"dir"`
	Versions []EngineStats `json:"versions"`
}

func (s *Service) Status(ctx context.Context) Status {
	engine, err := s.probe(ctx, false)
	st := Status{URL: s.kokoro.URL(), Available: err == nil, Engine: engine, Prewarm: s.pw.status()}
	if err != nil {
		st.Error = err.Error()
	}
	versions, serr := s.store.Stats()
	if serr != nil {
		slog.Warn("tts: не прочитал кэш", "err", serr)
	}
	st.Cache = CacheStatus{Dir: s.store.Dir(), Versions: versions}
	return st
}

// RemoveStale удаляет клипы всех версий движка, кроме текущей.
func (s *Service) RemoveStale() error {
	cur := s.Engine()
	if cur == "" {
		return errors.New("текущая версия движка ещё неизвестна — сервер озвучки ни разу не ответил")
	}
	versions, err := s.store.Stats()
	if err != nil {
		return err
	}
	for _, v := range versions {
		if v.Engine != cur {
			if err := s.store.RemoveEngine(v.Engine); err != nil {
				return err
			}
			slog.Info("tts: удалены клипы прежней версии движка", "engine", v.Engine, "clips", v.Clips)
		}
	}
	return nil
}
