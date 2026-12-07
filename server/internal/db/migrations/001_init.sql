-- Users -----------------------------------------------------------------------
CREATE TABLE users (
    id                   BIGSERIAL PRIMARY KEY,
    username             TEXT NOT NULL UNIQUE,
    display_name         TEXT NOT NULL DEFAULT '',
    password_hash        TEXT NOT NULL,
    role                 TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
    daily_goal           INT NOT NULL DEFAULT 20,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at        TIMESTAMPTZ,
    login_count          INT NOT NULL DEFAULT 0
);

-- Login history (activity, devices) -----------------------------------------
CREATE TABLE login_events (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip         TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX login_events_user_idx ON login_events (user_id, created_at DESC);

-- Key/value application settings (OpenAI etc.) -------------------------------
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Topics: each topic is bound to a trainer kind ------------------------------
CREATE TABLE topics (
    id           BIGSERIAL PRIMARY KEY,
    slug         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    subtitle     TEXT NOT NULL DEFAULT '',
    emoji        TEXT NOT NULL DEFAULT '',
    trainer_kind TEXT NOT NULL,
    theory_md    TEXT NOT NULL DEFAULT '',
    position     INT NOT NULL DEFAULT 0,
    is_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Exercises: generic prompt + list of reference answers + trainer-specific meta
CREATE TABLE exercises (
    id         BIGSERIAL PRIMARY KEY,
    topic_id   BIGINT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    prompt     TEXT NOT NULL,
    answers    TEXT[] NOT NULL DEFAULT '{}',
    meta       JSONB NOT NULL DEFAULT '{}',
    difficulty INT NOT NULL DEFAULT 1,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (topic_id, prompt)
);

-- Attempts: everything we know about each answer -----------------------------
CREATE TABLE attempts (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id      BIGINT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    exercise_id   BIGINT NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
    answer        TEXT NOT NULL DEFAULT '',
    category      TEXT NOT NULL DEFAULT '',   -- expected category (e.g. primary question type)
    selected      TEXT NOT NULL DEFAULT '',   -- user's choice (e.g. selected question type)
    skipped       BOOLEAN NOT NULL DEFAULT FALSE,
    is_correct    BOOLEAN NOT NULL DEFAULT FALSE,
    choice_correct BOOLEAN NOT NULL DEFAULT FALSE,
    score         INT,                         -- 1..10, NULL when skipped
    source        TEXT NOT NULL DEFAULT '',    -- reference | cache | llm | heuristic | skip
    feedback      TEXT NOT NULL DEFAULT '',
    corrected     TEXT NOT NULL DEFAULT '',
    skills        JSONB,                       -- {"grammar": 8, ...}
    errors        JSONB NOT NULL DEFAULT '[]', -- [{"tag": "...", "message": "..."}]
    duration_ms   INT NOT NULL DEFAULT 0,
    answer_words  INT NOT NULL DEFAULT 0,
    llm_latency_ms INT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX attempts_user_topic_idx ON attempts (user_id, topic_id, created_at DESC);
CREATE INDEX attempts_user_created_idx ON attempts (user_id, created_at DESC);
CREATE INDEX attempts_exercise_idx ON attempts (user_id, exercise_id, created_at DESC);

-- Cache of LLM verdicts: same exercise + same normalized answer = no new call
CREATE TABLE llm_cache (
    exercise_id   BIGINT NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
    normalized    TEXT NOT NULL,
    selected      TEXT NOT NULL DEFAULT '',
    result        JSONB NOT NULL,
    hits          INT NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (exercise_id, normalized, selected)
);

-- LLM call log (usage, cost, errors) -----------------------------------------
CREATE TABLE llm_calls (
    id                BIGSERIAL PRIMARY KEY,
    user_id           BIGINT REFERENCES users(id) ON DELETE SET NULL,
    model             TEXT NOT NULL,
    purpose           TEXT NOT NULL DEFAULT 'evaluate',
    prompt_tokens     INT NOT NULL DEFAULT 0,
    completion_tokens INT NOT NULL DEFAULT 0,
    latency_ms        INT NOT NULL DEFAULT 0,
    ok                BOOLEAN NOT NULL,
    error             TEXT NOT NULL DEFAULT '',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX llm_calls_created_idx ON llm_calls (created_at DESC);
