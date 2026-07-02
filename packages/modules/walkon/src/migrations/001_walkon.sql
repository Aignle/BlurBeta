-- Walk-On Songs module schema.

CREATE TABLE IF NOT EXISTS walkon_nominations (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    target_user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nominator_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_title          TEXT NOT NULL,
    artist              TEXT,
    link                TEXT NOT NULL,
    clip_start_seconds  INTEGER NOT NULL,
    clip_end_seconds    INTEGER NOT NULL,
    reason              TEXT,
    status              TEXT NOT NULL CHECK (status IN
                          ('voting','queued','ready','rejected','disabled','superseded')),
    yes_votes           INTEGER NOT NULL DEFAULT 0,
    no_votes            INTEGER NOT NULL DEFAULT 0,
    rejected_reason     TEXT,
    audio_filename      TEXT,
    created_at          INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    updated_at          INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_walkon_nom_status ON walkon_nominations (status);
CREATE INDEX IF NOT EXISTS idx_walkon_nom_target ON walkon_nominations (target_user_id);

CREATE TABLE IF NOT EXISTS walkon_votes (
    nomination_id   INTEGER NOT NULL REFERENCES walkon_nominations(id) ON DELETE CASCADE,
    voter_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vote            INTEGER NOT NULL CHECK (vote IN (1,-1)),
    created_at      INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    PRIMARY KEY (nomination_id, voter_user_id)
);

-- One active 'ready' song per target user. When a new ready song arrives,
-- service.ts marks the previous nomination as 'superseded' and replaces this row.
CREATE TABLE IF NOT EXISTS walkon_songs (
    target_user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    nomination_id   INTEGER NOT NULL REFERENCES walkon_nominations(id) ON DELETE CASCADE,
    audio_filename  TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 1,
    updated_at      INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS walkon_played (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      INTEGER NOT NULL REFERENCES stream_sessions(id) ON DELETE CASCADE,
    target_user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nomination_id   INTEGER REFERENCES walkon_nominations(id) ON DELETE SET NULL,
    played_at       INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    UNIQUE (session_id, target_user_id)
);
CREATE INDEX IF NOT EXISTS idx_walkon_played_session ON walkon_played (session_id);
