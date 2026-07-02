-- Core tables shared by all modules.
-- All timestamps are unix-seconds (INTEGER).

CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    twitch_user_id  TEXT UNIQUE,
    twitch_login    TEXT NOT NULL UNIQUE,        -- lowercase
    display_name    TEXT,
    is_subscriber   INTEGER NOT NULL DEFAULT 0,  -- 0/1
    last_seen_at    INTEGER,
    created_at      INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_users_login ON users (twitch_login);
CREATE INDEX IF NOT EXISTS idx_users_subscriber ON users (is_subscriber);

CREATE TABLE IF NOT EXISTS stream_sessions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  INTEGER NOT NULL,
    ended_at    INTEGER,
    notes       TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_active ON stream_sessions (ended_at);

CREATE TABLE IF NOT EXISTS event_logs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ts              INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    level           TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
    module          TEXT NOT NULL,
    event           TEXT NOT NULL,
    data_json       TEXT,
    actor_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_event_logs_module_ts ON event_logs (module, ts DESC);
CREATE INDEX IF NOT EXISTS idx_event_logs_ts ON event_logs (ts DESC);

CREATE TABLE IF NOT EXISTS module_settings (
    module      TEXT NOT NULL,
    key         TEXT NOT NULL,
    value_json  TEXT NOT NULL,
    PRIMARY KEY (module, key)
);
