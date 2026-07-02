CREATE TABLE IF NOT EXISTS cooldowns (
    key             TEXT PRIMARY KEY,
    scope           TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    reason          TEXT,
    metadata_json   TEXT
);
CREATE INDEX IF NOT EXISTS idx_cooldowns_expires_at ON cooldowns (expires_at);

CREATE TABLE IF NOT EXISTS active_effects (
    id              TEXT PRIMARY KEY,
    module_id       TEXT,
    effect_kind     TEXT NOT NULL,
    status          TEXT NOT NULL,
    started_at      TEXT,
    completed_at    TEXT,
    expires_at      TEXT,
    correlation_id  TEXT,
    payload_json    TEXT,
    details_json    TEXT,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_active_effects_status ON active_effects (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_active_effects_correlation ON active_effects (correlation_id);

CREATE TABLE IF NOT EXISTS active_curses (
    id              TEXT PRIMARY KEY,
    curse_type      TEXT NOT NULL,
    target          TEXT,
    status          TEXT NOT NULL,
    started_at      TEXT,
    expires_at      TEXT,
    correlation_id  TEXT,
    metadata_json   TEXT,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_active_curses_status ON active_curses (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    key             TEXT PRIMARY KEY,
    source          TEXT NOT NULL,
    first_seen_at   TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    correlation_id  TEXT
);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at ON idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS connector_status_events (
    id              TEXT PRIMARY KEY,
    connector_id    TEXT NOT NULL,
    status          TEXT NOT NULL,
    occurred_at     TEXT NOT NULL,
    message         TEXT,
    details_json    TEXT
);
CREATE INDEX IF NOT EXISTS idx_connector_status_events_connector ON connector_status_events (connector_id, occurred_at DESC);
