-- Игры — отдельная от тем сущность: у них свой словарь, партии и события.
-- Таблицы тем (topics/exercises/attempts) не трогаем, чтобы не сломать тренажёры.

-- Словарь для игр (Oxford 3000 + перевод). Одно слово может встречаться
-- несколькими частями речи (book — книга / бронировать), поэтому ключ (en, pos).
CREATE TABLE words (
    id          BIGSERIAL PRIMARY KEY,
    en          TEXT NOT NULL,
    pos         TEXT NOT NULL DEFAULT '',
    level       TEXT NOT NULL DEFAULT '',          -- CEFR: A1 / A2 / B1 / B2
    ru          TEXT NOT NULL,
    -- Дополнительные английские варианты, которые тоже засчитываются
    -- (слова с тем же переводом засчитываются автоматически, см. api/games.go).
    alts        TEXT[] NOT NULL DEFAULT '{}',
    -- Внутренность SVG (viewBox 0 0 100 100) без обёртки: обводку и «рукописное»
    -- дрожание добавляет UI. Пустая строка — картинки нет.
    picture     TEXT NOT NULL DEFAULT '',
    is_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (en, pos)
);
CREATE INDEX words_ru_idx ON words (lower(ru));

-- Одна партия в игру. Пишется целиком в конце партии.
CREATE TABLE game_sessions (
    id           BIGSERIAL PRIMARY KEY,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game         TEXT NOT NULL,
    started_at   TIMESTAMPTZ NOT NULL,
    ended_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    duration_ms  INT NOT NULL DEFAULT 0,
    score        INT NOT NULL DEFAULT 0,
    hits         INT NOT NULL DEFAULT 0,
    misses       INT NOT NULL DEFAULT 0,      -- слова, долетевшие до низа (сгоревшие жизни)
    wrong_calls  INT NOT NULL DEFAULT 0,      -- распознанные фразы, не совпавшие ни с одним словом
    best_combo   INT NOT NULL DEFAULT 0,
    level        INT NOT NULL DEFAULT 1,      -- до какого уровня скорости дошёл
    lives        INT NOT NULL DEFAULT 0,      -- сколько жизней было на старте
    options      JSONB NOT NULL DEFAULT '{}'  -- набор слов, уровни CEFR, модель распознавания
);
CREATE INDEX game_sessions_user_idx ON game_sessions (user_id, game, started_at);

-- Событие по слову: сбито (hit) или упущено. Нужны для подбора слов
-- (упущенные выпадают чаще), «трудных слов» и карты активности в профиле.
CREATE TABLE game_events (
    id           BIGSERIAL PRIMARY KEY,
    session_id   BIGINT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    word_id      BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
    hit          BOOLEAN NOT NULL,
    reaction_ms  INT NOT NULL DEFAULT 0,      -- от появления слова до выстрела
    heard        TEXT NOT NULL DEFAULT '',    -- что распознал Whisper (для отладки и статистики)
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX game_events_user_word_idx ON game_events (user_id, word_id);
CREATE INDEX game_events_user_time_idx ON game_events (user_id, created_at);
