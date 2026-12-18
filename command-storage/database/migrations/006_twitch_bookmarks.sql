BEGIN;

-- Permanent copy of every !bookmark. Twitch deletes VODs (and their markers)
-- after a while; this table keeps the note and timestamp for good.
CREATE TABLE IF NOT EXISTS twitch_bookmarks (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    broadcaster_id TEXT NOT NULL,
    twitch_stream_id TEXT,
    stream_title TEXT,
    stream_game TEXT,
    stream_started_at TIMESTAMPTZ,
    note TEXT NOT NULL CHECK (char_length(note) BETWEEN 1 AND 140),
    created_by_id TEXT,
    created_by_name TEXT NOT NULL,
    -- Seconds into the stream, from Twitch's marker or worked out from the stream start.
    position_seconds INTEGER CHECK (position_seconds IS NULL OR position_seconds >= 0),
    twitch_marker_id TEXT,
    -- False when Twitch refused the marker but the bookmark was still saved.
    marker_created BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS twitch_bookmarks_recent_idx
    ON twitch_bookmarks (broadcaster_id, created_at DESC);

COMMIT;
