package api

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseModelPath(t *testing.T) {
	ok := []string{
		"onnx-community/whisper-base.en/resolve/main/onnx/model.onnx",
		"onnx-community/whisper-tiny.en/resolve/main/onnx/encoder_model.onnx",
		"onnx-community/whisper-base.en/resolve/main/config.json",
	}
	for _, p := range ok {
		if _, _, good := parseModelPath(p); !good {
			t.Errorf("%s: должен пропускаться", p)
		}
	}
	bad := []string{
		"someone/else/resolve/main/model.onnx",                  // чужой репозиторий
		"onnx-community/whisper-base.en/resolve/dev/model.onnx", // не main
		"onnx-community/whisper-base.en/resolve/main/../x",
		"onnx-community/whisper-base.en/resolve/main/.secret",
		"onnx-community/whisper-base.en/resolve/main/a/b/c/d",
		"onnx-community/whisper-base.en/tree/main/model.onnx",
		"onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx", // озвучка теперь синтезирует на сервере
	}
	for _, p := range bad {
		if _, _, good := parseModelPath(p); good {
			t.Errorf("%s: должен отклоняться", p)
		}
	}
}

// Два ученика одновременно просят файл, которого на сервере нет: HF качается один раз,
// оба получают байты по мере скачивания, а дальше файл отдаётся с диска.
func TestModelStoreDownloadsOnceAndStreams(t *testing.T) {
	body := bytes.Repeat([]byte("whisper"), 200_000) // ~1,4 МБ
	var hits atomic.Int32
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/onnx-community/whisper-base.en/resolve/main/onnx/model.onnx" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		w.Header().Set("Content-Length", "1400000")
		w.Write(body[:700_000])
		w.(http.Flusher).Flush()
		<-release // вторая половина — когда оба клиента уже подключились
		w.Write(body[700_000:])
	}))
	defer upstream.Close()
	defer func(h string) { hfHost = h }(hfHost)
	hfHost = upstream.URL

	s := &Server{}
	s.UseModels(t.TempDir())
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/models/{path...}", s.handleModelFile)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	url := srv.URL + "/api/models/onnx-community/whisper-base.en/resolve/main/onnx/model.onnx"

	var wg sync.WaitGroup
	got := make([][]byte, 2)
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := http.Get(url)
			if err != nil {
				t.Error(err)
				return
			}
			defer res.Body.Close()
			if res.ContentLength != int64(len(body)) {
				t.Errorf("Content-Length = %d, нужен размер файла для прогресса", res.ContentLength)
			}
			got[i], _ = io.ReadAll(res.Body)
		}()
	}
	time.Sleep(200 * time.Millisecond)
	close(release)
	wg.Wait()
	for i, g := range got {
		if !bytes.Equal(g, body) {
			t.Errorf("клиент %d получил %d байт вместо %d", i, len(g), len(body))
		}
	}
	if n := hits.Load(); n != 1 {
		t.Errorf("Hugging Face запрошен %d раз, нужен 1", n)
	}
	onDisk, err := os.ReadFile(filepath.Join(s.models.dir, "onnx-community/whisper-base.en/onnx/model.onnx"))
	if err != nil || !bytes.Equal(onDisk, body) {
		t.Fatalf("файл на диске не совпал: %v", err)
	}
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	again, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !bytes.Equal(again, body) || hits.Load() != 1 {
		t.Error("повторный запрос должен отдаваться с диска, без Hugging Face")
	}

	// Необязательный файл, которого нет и на HF, — честный 404, без записи на диск.
	res, err = http.Get(srv.URL + "/api/models/onnx-community/whisper-base.en/resolve/main/generation_config.json")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Errorf("нет файла на HF: статус %d, нужен 404", res.StatusCode)
	}
}
