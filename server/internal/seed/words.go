package seed

import (
	"bufio"
	"context"
	"embed"
	_ "embed"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Словарь Oxford 3000 (слово, часть речи, уровень CEFR) с русским переводом.
// Служебные слова (артикли, предлоги, местоимения…) исключены: их не назвать
// «по картинке», и для игры они бесполезны.
//
//go:embed words_oxford3000.json
var oxfordWords []byte

// Мультяшные SVG-картинки. Формат файлов описан в заголовке pictures/01_animals.txt.
//
//go:embed pictures/*.txt
var pictureFiles embed.FS

// picturesVersion увеличивается, когда добавлены новые картинки. Сид картинок
// выполняется один раз на версию и заполняет только пустые picture, поэтому
// картинки, изменённые или удалённые админом, не перетираются.
const picturesVersion = "1"

type seedWord struct {
	EN    string `json:"en"`
	POS   string `json:"pos"`
	Level string `json:"level"`
	RU    string `json:"ru"`
}

func seedWords(ctx context.Context, pool *pgxpool.Pool) error {
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM words`).Scan(&n); err != nil {
		return err
	}
	// Словарь заливается только в пустую таблицу: правки админа не перетираются.
	if n == 0 {
		var items []seedWord
		if err := json.Unmarshal(oxfordWords, &items); err != nil {
			return fmt.Errorf("seed words: %w", err)
		}
		rows := make([][]any, 0, len(items))
		for _, w := range items {
			rows = append(rows, []any{w.EN, w.POS, w.Level, w.RU})
		}
		if _, err := pool.CopyFrom(ctx, pgx.Identifier{"words"}, []string{"en", "pos", "level", "ru"}, pgx.CopyFromRows(rows)); err != nil {
			return fmt.Errorf("seed words: %w", err)
		}
		slog.Info("words seeded", "count", len(items))
	}
	return seedPictures(ctx, pool)
}

func seedPictures(ctx context.Context, pool *pgxpool.Pool) error {
	var applied string
	_ = pool.QueryRow(ctx, `SELECT value FROM settings WHERE key='seed.pictures'`).Scan(&applied)
	if applied == picturesVersion {
		return nil
	}
	pics, aliases, err := parsePictures()
	if err != nil {
		return err
	}
	for a, target := range aliases {
		if p, ok := pics[target]; ok {
			if _, own := pics[a]; !own {
				pics[a] = p
			}
		}
	}
	keys := make([]string, 0, len(pics))
	for k := range pics {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	set := 0
	for _, en := range keys {
		// Картинка — у одной строки слова: предпочитаем существительное
		// (book-книга, а не book-бронировать), иначе первую по id.
		tag, err := pool.Exec(ctx, `UPDATE words SET picture=$2, updated_at=now() WHERE id = (
				SELECT id FROM words WHERE en=$1 ORDER BY (pos='noun') DESC, id LIMIT 1
			) AND picture=''`, en, pics[en])
		if err != nil {
			return err
		}
		set += int(tag.RowsAffected())
	}
	if _, err := pool.Exec(ctx, `INSERT INTO settings(key,value) VALUES ('seed.pictures',$1)
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, picturesVersion); err != nil {
		return err
	}
	slog.Info("word pictures seeded", "version", picturesVersion, "updated", set)
	return nil
}

// parsePictures читает файлы вида:
//
//	@cat
//	<path .../>
//	@kitty=cat      — синоним, та же картинка
func parsePictures() (map[string]string, map[string]string, error) {
	pics := map[string]string{}
	aliases := map[string]string{}
	entries, err := pictureFiles.ReadDir("pictures")
	if err != nil {
		return nil, nil, err
	}
	for _, e := range entries {
		f, err := pictureFiles.Open("pictures/" + e.Name())
		if err != nil {
			return nil, nil, err
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		cur := ""
		var b strings.Builder
		flush := func() {
			if cur != "" {
				pics[cur] = b.String()
			}
			cur = ""
			b.Reset()
		}
		for sc.Scan() {
			line := strings.TrimRight(sc.Text(), " \t")
			switch {
			case strings.HasPrefix(line, "#") || strings.TrimSpace(line) == "":
			case strings.HasPrefix(line, "@"):
				flush()
				name := strings.TrimPrefix(line, "@")
				if a, t, ok := strings.Cut(name, "="); ok {
					aliases[a] = t
				} else {
					cur = name
				}
			default:
				b.WriteString(line)
			}
		}
		flush()
		_ = f.Close()
		if err := sc.Err(); err != nil {
			return nil, nil, err
		}
	}
	return pics, aliases, nil
}
