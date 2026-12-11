package api

// Раздача файлов нейросетей для браузера (распознавание речи Whisper) с нашего сервера.
// Озвучка Kokoro раньше тоже работала в браузере и раздавалась отсюда; теперь она синтезирует
// на сервере (см. tts.go), и её файлы браузеру больше не нужны.
//
// Раньше браузер ученика качал модели напрямую с Hugging Face. CDN HF работает неровно:
// полмегабайта могут идти 7 секунд, а запрос — повиснуть совсем, и вместе с ним
// повисала загрузка модели; из части сетей HF недоступен вовсе. Теперь сервер держит
// копию в MODELS_DIR и отдаёт её сам. Файла нет — скачивает с HF один раз, отдавая байты
// по мере скачивания (у ученика идёт прогресс); параллельные запросы того же файла
// читают ту же загрузку, а не качают его заново.
//
// Адреса повторяют схему HF — /api/models/{org}/{repo}/resolve/main/{файл}, — поэтому
// в transformers.js достаточно поменять remoteHost. Префикс /api — чтобы в разработке
// запросы шли через тот же прокси ng serve, что и остальное API.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Откуда качать отсутствующие файлы; переменная — чтобы тест подставил свой сервер.
var hfHost = "https://huggingface.co"

// Только известные репозитории: иначе сервер стал бы открытым прокси к Hugging Face.
var modelRepos = map[string]bool{
	"onnx-community/whisper-tiny.en":  true,
	"onnx-community/whisper-base.en":  true,
	"onnx-community/whisper-small.en": true,
}

// До трёх уровней вложенности, каждый сегмент начинается с буквы или цифры —
// так в путь не пролезут «..» и скрытые файлы.
var modelFileRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*){0,2}$`)

// Если HF замолчал на минуту посреди файла — обрываем, иначе загрузка висела бы вечно.
const modelStallTimeout = time.Minute

type modelStore struct {
	dir    string
	client *http.Client
	mu     sync.Mutex
	active map[string]*modelDownload // путь на диске → идущее скачивание
}

func newModelStore(dir string) *modelStore {
	return &modelStore{
		dir: dir,
		client: &http.Client{Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
		}},
		active: map[string]*modelDownload{},
	}
}

// modelDownload — скачивание одного файла во временный файл рядом с целевым.
// Читатели «догоняют» его по мере записи: n растёт, cond будит ожидающих.
type modelDownload struct {
	mu        sync.Mutex
	cond      *sync.Cond
	tmp       string
	size      int64 // Content-Length от HF; -1 — неизвестен
	n         int64 // уже записано во tmp
	done      bool
	err       error
	ready     chan struct{} // закрыт, когда известен размер (или случилась ошибка)
	readyOnce sync.Once
	finished  chan struct{}
}

type upstreamError struct{ status int }

func (e *upstreamError) Error() string {
	return fmt.Sprintf("Hugging Face ответил %d", e.status)
}

// UseModels включает раздачу моделей из dir.
func (s *Server) UseModels(dir string) { s.models = newModelStore(dir) }

func (s *Server) handleModelFile(w http.ResponseWriter, r *http.Request) {
	repo, file, ok := parseModelPath(r.PathValue("path"))
	if !ok {
		writeErr(w, http.StatusNotFound, "Нет такого файла модели")
		return
	}
	s.models.serve(w, r, repo, file)
}

func parseModelPath(p string) (repo, file string, ok bool) {
	parts := strings.SplitN(p, "/", 5) // org, имя, "resolve", "main", файл
	if len(parts) != 5 || parts[2] != "resolve" || parts[3] != "main" {
		return "", "", false
	}
	repo = parts[0] + "/" + parts[1]
	if !modelRepos[repo] || !modelFileRe.MatchString(parts[4]) {
		return "", "", false
	}
	return repo, parts[4], true
}

func (m *modelStore) path(repo, file string) string {
	return filepath.Join(m.dir, filepath.FromSlash(repo), filepath.FromSlash(file))
}

func (m *modelStore) serve(w http.ResponseWriter, r *http.Request, repo, file string) {
	path := m.path(repo, file)
	// Браузер и так кладёт модели в свой кэш (OPFS/Cache Storage); HTTP-кэш хранил бы
	// вторую копию тех же сотен мегабайт.
	w.Header().Set("Cache-Control", "no-store")
	if serveFile(w, r, path) {
		return
	}
	d := m.download(repo, file, path)
	if d == nil { // успел докачаться, пока мы проверяли
		if !serveFile(w, r, path) {
			writeErr(w, http.StatusBadGateway, "Файл модели недоступен")
		}
		return
	}
	m.follow(w, r, d, path)
}

func serveFile(w http.ResponseWriter, r *http.Request, path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		return false
	}
	http.ServeContent(w, r, filepath.Base(path), st.ModTime(), f)
	return true
}

// download возвращает идущее скачивание файла или начинает новое.
// nil — файл уже лежит на диске.
func (m *modelStore) download(repo, file, path string) *modelDownload {
	m.mu.Lock()
	defer m.mu.Unlock()
	if d := m.active[path]; d != nil {
		return d
	}
	if _, err := os.Stat(path); err == nil {
		return nil
	}
	d := &modelDownload{size: -1, ready: make(chan struct{}), finished: make(chan struct{})}
	d.cond = sync.NewCond(&d.mu)
	m.active[path] = d
	go m.fetch(repo, file, path, d)
	return d
}

func (m *modelStore) fetch(repo, file, path string, d *modelDownload) {
	start := time.Now()
	err := m.fetchTo(repo, file, path, d)
	d.mu.Lock()
	d.done, d.err = true, err
	n := d.n
	d.cond.Broadcast()
	d.mu.Unlock()
	d.readyOnce.Do(func() { close(d.ready) })
	m.mu.Lock()
	delete(m.active, path)
	m.mu.Unlock()
	close(d.finished)
	if err != nil {
		var ue *upstreamError
		if errors.As(err, &ue) && ue.status == http.StatusNotFound {
			// Необязательные файлы transformers.js запрашивает наугад — это не ошибка.
			slog.Debug("models: нет на Hugging Face", "file", repo+"/"+file)
			return
		}
		slog.Warn("models: не скачался", "file", repo+"/"+file, "err", err)
		return
	}
	slog.Info("models: скачан", "file", repo+"/"+file, "mb", n>>20, "s", int(time.Since(start).Seconds()))
}

func (m *modelStore) fetchTo(repo, file, path string, d *modelDownload) (err error) {
	ctx, cancel := context.WithCancel(context.Background()) // загрузка живёт дольше запроса, который её начал
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, hfHost+"/"+repo+"/resolve/main/"+file, nil)
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return &upstreamError{resp.StatusCode}
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".part-*")
	if err != nil {
		return err
	}
	defer func() {
		f.Close()
		if err != nil {
			os.Remove(f.Name())
		}
	}()
	d.mu.Lock()
	d.tmp, d.size = f.Name(), resp.ContentLength
	d.mu.Unlock()
	d.readyOnce.Do(func() { close(d.ready) })

	stall := time.AfterFunc(modelStallTimeout, cancel)
	defer stall.Stop()
	buf := make([]byte, 256<<10)
	for {
		k, rerr := resp.Body.Read(buf)
		if k > 0 {
			stall.Reset(modelStallTimeout)
			if _, werr := f.Write(buf[:k]); werr != nil {
				return werr
			}
			d.mu.Lock()
			d.n += int64(k)
			d.cond.Broadcast()
			d.mu.Unlock()
		}
		if errors.Is(rerr, io.EOF) {
			break
		}
		if rerr != nil {
			if ctx.Err() != nil {
				return fmt.Errorf("Hugging Face замолчал на %v", modelStallTimeout)
			}
			return rerr
		}
	}
	if d.size >= 0 && d.n != d.size {
		return fmt.Errorf("скачано %d байт из %d", d.n, d.size)
	}
	if err := f.Close(); err != nil {
		return err
	}
	// Переименование атомарно: под настоящим именем файл появляется только целиком.
	// Читатели, открывшие временный файл, дочитывают его по старому дескриптору.
	return os.Rename(f.Name(), path)
}

// follow отдаёт файл, который ещё скачивается: столько, сколько уже записано,
// и дальше по мере записи.
func (m *modelStore) follow(w http.ResponseWriter, r *http.Request, d *modelDownload, path string) {
	select {
	case <-d.ready:
	case <-r.Context().Done():
		return
	}
	d.mu.Lock()
	tmp, size, err := d.tmp, d.size, d.err
	d.mu.Unlock()
	if tmp == "" { // HF не отдал файл
		var ue *upstreamError
		if errors.As(err, &ue) && ue.status == http.StatusNotFound {
			// Необязательные файлы (например, generation_config.json) transformers.js
			// запрашивает наугад — 404 для него нормальный ответ.
			writeErr(w, http.StatusNotFound, "Нет такого файла модели")
			return
		}
		writeErr(w, http.StatusBadGateway, "Не удалось скачать модель: "+err.Error())
		return
	}
	f, oerr := os.Open(tmp)
	if oerr != nil { // уже докачался и переименован
		if !serveFile(w, r, path) {
			writeErr(w, http.StatusBadGateway, "Файл модели недоступен")
		}
		return
	}
	defer f.Close()

	ct := mime.TypeByExtension(filepath.Ext(path))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	if size >= 0 {
		// Размер нужен браузеру для полоски прогресса. Если загрузка оборвётся,
		// тело окажется короче — браузер увидит обрыв, а не «успешный» битый файл.
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	// cond.Wait не умеет ждать контекст — будим ожидание, когда клиент ушёл.
	stop := context.AfterFunc(r.Context(), func() {
		d.mu.Lock()
		d.cond.Broadcast()
		d.mu.Unlock()
	})
	defer stop()

	buf := make([]byte, 256<<10)
	var off int64
	for {
		d.mu.Lock()
		for d.n <= off && !d.done && r.Context().Err() == nil {
			d.cond.Wait()
		}
		n, done := d.n, d.done
		d.mu.Unlock()
		if r.Context().Err() != nil {
			return
		}
		for off < n {
			k, rerr := f.ReadAt(buf[:min(int64(len(buf)), n-off)], off)
			if k > 0 {
				if _, werr := w.Write(buf[:k]); werr != nil {
					return
				}
				off += int64(k)
			}
			if rerr != nil && !errors.Is(rerr, io.EOF) {
				return
			}
			if k == 0 {
				break
			}
		}
		if done && off >= n {
			return
		}
	}
}

// ensure скачивает файл на сервер, если его там ещё нет.
func (m *modelStore) ensure(ctx context.Context, repo, file string) error {
	d := m.download(repo, file, m.path(repo, file))
	if d == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-d.finished:
		return d.err
	}
}

// ---- предзагрузка ----------------------------------------------------------------

// PrefetchModels заранее скачивает на сервер модель распознавания речи под текущие настройки,
// чтобы первый ученик не ждал, пока сервер сам качает её с Hugging Face.
func (s *Server) PrefetchModels(ctx context.Context) {
	s.prefetchWhisper(ctx, s.gameSettings(ctx).ASRModel)
}

// Файлы Whisper, которые запрашивает asr.worker.ts: на видеокарте — энкодер fp32 и
// декодер q4, на процессоре — оба q8 (в репозитории это *_quantized).
var whisperFiles = []string{
	"config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json",
	"onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx",
	"onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx",
}

func (s *Server) prefetchWhisper(ctx context.Context, model string) {
	repo := "onnx-community/whisper-" + model
	if s.models == nil || !modelRepos[repo] {
		return
	}
	for _, f := range whisperFiles {
		if err := s.models.ensure(ctx, repo, f); err != nil && ctx.Err() != nil {
			return
		}
	}
	slog.Info("models: распознавание на сервере", "dir", filepath.Join(s.models.dir, repo))
}
