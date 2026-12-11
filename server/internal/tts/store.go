package tts

// Постоянный кэш клипов на диске.
//
// Раскладка: {dir}/{движок}/{ключ[:2]}/{ключ}.mp3, где «движок» — версия Kokoro-FastAPI
// плюс ревизия нашей обработки (см. engineName). Клип не стареет и не вытесняется:
// синтез стоит процессорного времени, а результат детерминирован — пока не поменялись
// движок, голос, скорость или текст, звук тот же. Новая версия движка пишет в свой
// каталог, а старые удаляются только вручную из админки.
//
// Кэш лежит у Go-сервера, а не в контейнере озвучки: контейнер без состояния (веса
// зашиты в образ), его можно пересоздать или обновить, и ни один клип не пропадёт.

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Store — каталог с клипами.
type Store struct{ dir string }

// NewStore. Путь делаем абсолютным: админка показывает, где именно лежит кэш, — по
// относительному «tts-cache» не понять, на какой диск его выносить при деплое.
func NewStore(dir string) *Store {
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	return &Store{dir: dir}
}

// Dir — корень кэша (для админки и логов).
func (s *Store) Dir() string { return s.dir }

// Имя каталога движка попадает в путь — пускаем только безопасные символы.
var engineRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)

func validEngine(e string) bool { return engineRe.MatchString(e) }

func (s *Store) path(engine, key string) string {
	return filepath.Join(s.dir, engine, key[:2], key+".mp3")
}

// Get — путь к клипу, если он уже есть.
func (s *Store) Get(engine, key string) (string, bool) {
	p := s.path(engine, key)
	st, err := os.Stat(p)
	return p, err == nil && st.Mode().IsRegular() && st.Size() > 0
}

// Put сохраняет клип так, чтобы он пережил и падение процесса, и отключение питания:
// временный файл → fsync → переименование (атомарно) → fsync каталога. Под настоящим
// именем файл появляется только целиком, поэтому битый клип никогда не выдаётся за готовый.
func (s *Store) Put(engine, key string, data []byte) (string, error) {
	p := s.path(engine, key)
	dir := filepath.Dir(p)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(dir, ".part-*")
	if err != nil {
		return "", err
	}
	tmp := f.Name()
	ok := false
	defer func() {
		if !ok {
			f.Close()
			os.Remove(tmp)
		}
	}()
	if _, err := f.Write(data); err != nil {
		return "", err
	}
	if err := f.Sync(); err != nil {
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if err := os.Chmod(tmp, 0o644); err != nil { // CreateTemp создаёт 0600 — а читать может и другой пользователь (бэкап)
		return "", err
	}
	if err := os.Rename(tmp, p); err != nil {
		return "", err
	}
	ok = true
	syncDir(dir)
	return p, nil
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync() // не везде поддерживается (Windows) — это лишь дополнительная страховка
		d.Close()
	}
}

// EngineStats — сколько клипов и места у одной версии движка.
type EngineStats struct {
	Engine string `json:"engine"`
	Clips  int    `json:"clips"`
	Bytes  int64  `json:"bytes"`
}

// Stats обходит кэш по версиям движка. Десятки тысяч файлов обходятся за доли секунды,
// поэтому отдельный учёт (и риск его рассинхрона с диском) не нужен.
func (s *Store) Stats() ([]EngineStats, error) {
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []EngineStats{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []EngineStats{}
	for _, e := range entries {
		if !e.IsDir() || !validEngine(e.Name()) {
			continue
		}
		st := EngineStats{Engine: e.Name()}
		_ = filepath.WalkDir(filepath.Join(s.dir, e.Name()), func(_ string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".mp3") {
				return nil
			}
			if info, err := d.Info(); err == nil {
				st.Clips++
				st.Bytes += info.Size()
			}
			return nil
		})
		out = append(out, st)
	}
	slices.SortFunc(out, func(a, b EngineStats) int { return strings.Compare(a.Engine, b.Engine) })
	return out, nil
}

// RemoveEngine удаляет все клипы одной версии движка (устаревшие — по кнопке в админке).
func (s *Store) RemoveEngine(engine string) error {
	if !validEngine(engine) {
		return errors.New("некорректное имя версии")
	}
	return os.RemoveAll(filepath.Join(s.dir, engine))
}

// Последняя версия движка, с которой работал сервер. Нужна, чтобы отдавать готовые клипы,
// даже если при старте сервера контейнер озвучки ещё не поднялся или лежит.
const engineFile = "engine.txt"

func (s *Store) LoadEngine() string {
	b, err := os.ReadFile(filepath.Join(s.dir, engineFile))
	if e := strings.TrimSpace(string(b)); err == nil && validEngine(e) {
		return e
	}
	return ""
}

func (s *Store) SaveEngine(engine string) error {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	tmp := filepath.Join(s.dir, "."+engineFile)
	if err := os.WriteFile(tmp, []byte(engine+"\n"), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.dir, engineFile))
}
