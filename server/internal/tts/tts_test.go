package tts

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestNormalizeText(t *testing.T) {
	cases := map[string]string{
		"apple":           "apple.",
		"  ice   cream ":  "ice cream.",
		"o’clock":         "o'clock.",
		"Hello!":          "Hello!",
		"Welcome aboard…": "Welcome aboard…",
		"T-shirt":         "T-shirt.",
		"café":            "café.",
	}
	for in, want := range cases {
		got, err := NormalizeText(in)
		if err != nil || got != want {
			t.Errorf("%q → %q, %v; ждали %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "   ", "яблоко", "123", "<script>", string(make([]byte, MaxTextLen+1))} {
		if _, err := NormalizeText(bad); !errors.Is(err, ErrBadParams) {
			t.Errorf("%q: должно отклоняться, а получили %v", bad, err)
		}
	}
}

func TestParamsKeyIsStable(t *testing.T) {
	a, _ := NewParams("apple", "af_heart", "", 0.5, 1)
	b, _ := NewParams(" apple. ", "af_heart", "", 0.3, 1.001) // доля без смеси не важна; скорость округляется
	if a.Key() != b.Key() {
		t.Fatal("одинаковый звук — разные ключи кэша")
	}
	c, _ := NewParams("apple", "af_heart", "af_heart", 0.3, 1) // смесь с самим собой — тот же голос
	if a.Key() != c.Key() {
		t.Fatal("смесь голоса с самим собой дала другой ключ")
	}
	d, _ := NewParams("apple", "af_heart", "bf_emma", 0.3, 1)
	if d.VoiceSpec() != "af_heart(0.7)+bf_emma(0.3)" {
		t.Fatalf("VoiceSpec = %q", d.VoiceSpec())
	}
	if d.Key() == a.Key() {
		t.Fatal("смесь голосов не попала в ключ")
	}
	if _, err := NewParams("apple", "zz_nobody", "", 0, 1); !errors.Is(err, ErrBadParams) {
		t.Fatal("неизвестный голос пропущен")
	}
	if _, err := NewParams("apple", "af_heart", "", 0, 5); !errors.Is(err, ErrBadParams) {
		t.Fatal("скорость вне диапазона пропущена")
	}
}

// fakeKokoro — контейнер озвучки в миниатюре: считает синтезы, умеет «падать» и тормозить.
type fakeKokoro struct {
	srv     *httptest.Server
	version atomic.Value
	calls   atomic.Int32
	down    atomic.Bool
	gate    chan struct{} // если задан — синтез ждёт его закрытия
	mu      sync.Mutex
	last    speechRequest
}

func newFakeKokoro(t *testing.T) *fakeKokoro {
	f := &fakeKokoro{}
	f.version.Store("0.10.0")
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if f.down.Load() {
			// Имитируем остановленный контейнер: рвём соединение.
			hj, _ := w.(http.Hijacker)
			c, _, _ := hj.Hijack()
			c.Close()
			return
		}
		switch r.URL.Path {
		case "/openapi.json":
			json.NewEncoder(w).Encode(map[string]any{"info": map[string]string{"title": "Kokoro TTS API", "version": f.version.Load().(string)}})
		case "/v1/audio/speech":
			var in speechRequest
			json.NewDecoder(r.Body).Decode(&in)
			f.mu.Lock()
			f.last = in
			f.mu.Unlock()
			f.calls.Add(1)
			if f.gate != nil {
				<-f.gate
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Write(append([]byte("ID3"), []byte(in.Voice+"|"+in.Input)...))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func newTestService(t *testing.T, f *fakeKokoro, dir string) *Service {
	s := NewService(NewKokoro(f.srv.URL, ""), NewStore(dir))
	s.Start(context.Background())
	return s
}

// Главное требование к кэшу: клип синтезируется один раз и переживает перезапуск сервера,
// а при упавшем контейнере готовые клипы всё равно отдаются.
func TestClipCachedPersistently(t *testing.T) {
	f := newFakeKokoro(t)
	dir := t.TempDir()
	p, _ := NewParams("apple", "af_heart", "bf_emma", 0.3, 0.8)

	s := newTestService(t, f, dir)
	path, err := s.Clip(context.Background(), p)
	if err != nil {
		t.Fatal(err)
	}
	if f.last.Input != "apple." || f.last.Voice != "af_heart(0.7)+bf_emma(0.3)" || f.last.Speed != 0.8 || f.last.ResponseFormat != "mp3" || f.last.NormalizationOptions.Normalize {
		t.Fatalf("в Kokoro ушло не то: %+v", f.last)
	}
	if _, err := s.Clip(context.Background(), p); err != nil || f.calls.Load() != 1 {
		t.Fatalf("повторный запрос синтезировал заново: calls=%d err=%v", f.calls.Load(), err)
	}

	// «Перезапуск сервера», контейнер озвучки при этом лежит.
	f.down.Store(true)
	s2 := NewService(NewKokoro(f.srv.URL, ""), NewStore(dir))
	s2.Start(context.Background())
	path2, err := s2.Clip(context.Background(), p)
	if err != nil || path2 != path {
		t.Fatalf("после перезапуска клип не нашёлся в кэше: %v %v", path2, err)
	}
	// А нового клипа без контейнера не будет — и это понятная ошибка, а не зависание.
	q, _ := NewParams("banana", "af_heart", "", 0, 1)
	if _, err := s2.Clip(context.Background(), q); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("ждали ErrUnavailable, получили %v", err)
	}
	if f.calls.Load() != 1 {
		t.Fatalf("синтезов %d, ждали 1", f.calls.Load())
	}
}

// Двадцать учеников одновременно просят одно слово — модель синтезирует его один раз.
func TestClipSingleFlight(t *testing.T) {
	f := newFakeKokoro(t)
	f.gate = make(chan struct{})
	s := newTestService(t, f, t.TempDir())
	p, _ := NewParams("orange", "am_adam", "", 0, 1)

	var wg sync.WaitGroup
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.Clip(context.Background(), p)
			errs <- err
		}()
	}
	time.Sleep(100 * time.Millisecond) // все успели встать в ожидание
	close(f.gate)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := f.calls.Load(); n != 1 {
		t.Fatalf("синтезов %d, ждали 1", n)
	}
}

// Обновили образ — новые клипы ложатся в новый каталог, старые остаются (и видны как устаревшие).
func TestEngineVersionSeparatesCache(t *testing.T) {
	f := newFakeKokoro(t)
	dir := t.TempDir()
	s := newTestService(t, f, dir)
	p, _ := NewParams("apple", "af_heart", "", 0, 1)
	old, err := s.Clip(context.Background(), p)
	if err != nil {
		t.Fatal(err)
	}
	f.version.Store("0.11.0")
	s.markDown(nil) // как после перезапуска контейнера: версию переспросим сразу
	s.probedAt = time.Time{}
	q, _ := NewParams("banana", "af_heart", "", 0, 1)
	if _, err := s.Clip(context.Background(), q); err != nil {
		t.Fatal(err)
	}
	if s.Engine() != engineName("0.11.0") {
		t.Fatalf("версия движка не обновилась: %s", s.Engine())
	}
	st, _ := s.store.Stats()
	if len(st) != 2 {
		t.Fatalf("ждали два каталога версий, получили %+v", st)
	}
	if _, err := os.Stat(old); err != nil {
		t.Fatal("клип прежней версии пропал без команды админа")
	}
	if err := s.RemoveStale(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("устаревший клип не удалился")
	}
	if NewStore(dir).LoadEngine() != engineName("0.11.0") {
		t.Fatal("версия движка не сохранилась на диск")
	}
}

// Предозвучка проходит весь список, пропускает готовое и уступает живым запросам.
func TestPrewarm(t *testing.T) {
	f := newFakeKokoro(t)
	s := newTestService(t, f, t.TempDir())
	ready, _ := NewParams("one", "af_heart", "", 0, 1)
	if _, err := s.Clip(context.Background(), ready); err != nil {
		t.Fatal(err)
	}
	var items []Params
	for _, w := range []string{"one", "two", "three", "four"} {
		p, _ := NewParams(w, "af_heart", "", 0, 1)
		items = append(items, p)
	}
	s.Prewarm(items)
	deadline := time.Now().Add(5 * time.Second)
	for s.pw.status().Running && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	st := s.pw.status()
	if st.Running || st.Done != 4 || st.Synthesized != 3 || st.Failed != 0 {
		t.Fatalf("статус предозвучки: %+v", st)
	}
	if f.calls.Load() != 4 { // 1 живой + 3 новых в предозвучке
		t.Fatalf("синтезов %d, ждали 4", f.calls.Load())
	}
}

// Ученик просит слово, которое предозвучка как раз ждёт в очереди (уступая живым запросам).
// Запрос должен поднять его приоритет, а не повиснуть: иначе предозвучка ждала бы, пока
// не останется живых запросов, а живой запрос ждал бы её.
func TestLiveRequestJoinsBackgroundFlight(t *testing.T) {
	f := newFakeKokoro(t)
	f.gate = make(chan struct{})
	s := newTestService(t, f, t.TempDir())
	a, _ := NewParams("alpha", "af_heart", "", 0, 1)
	b, _ := NewParams("bravo", "af_heart", "", 0, 1)

	liveA := make(chan error, 1)
	go func() { _, err := s.Clip(context.Background(), a); liveA <- err }() // живой синтез держит модель
	time.Sleep(50 * time.Millisecond)
	s.Prewarm([]Params{b}) // фоновый «bravo» ждёт: есть живые запросы
	time.Sleep(100 * time.Millisecond)
	if n := f.calls.Load(); n != 1 {
		t.Fatalf("фоновый синтез не уступил живому: calls=%d", n)
	}

	liveB := make(chan error, 1)
	go func() { _, err := s.Clip(context.Background(), b); liveB <- err }()
	time.Sleep(50 * time.Millisecond)
	close(f.gate)
	for _, ch := range []chan error{liveA, liveB} {
		select {
		case err := <-ch:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("живой запрос повис за фоновым")
		}
	}
	if n := f.calls.Load(); n != 2 {
		t.Fatalf("синтезов %d, ждали 2 (bravo — один раз на предозвучку и ученика)", n)
	}
}

// Шлюз tts-gate отвечает 502/503/504, пока контейнер озвучки перезапускается: это не ошибка
// слова, а временная недоступность — предозвучка должна подождать, а не пропустить слово.
func TestGatewayErrorsMeanUnavailable(t *testing.T) {
	for _, code := range []int{http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "nginx", code)
		}))
		_, err := NewKokoro(srv.URL, "").Speech(context.Background(), "apple.", "af_heart", 1)
		srv.Close()
		if !errors.Is(err, ErrUnavailable) {
			t.Errorf("%d: ждали ErrUnavailable, получили %v", code, err)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"detail":"bad voice"}`, http.StatusBadRequest)
	}))
	defer srv.Close()
	var ue *UpstreamError
	if _, err := NewKokoro(srv.URL, "").Speech(context.Background(), "apple.", "zz", 1); !errors.As(err, &ue) || ue.Status != 400 {
		t.Errorf("400 — ошибка запроса, а не недоступность: %v", err)
	}
}
