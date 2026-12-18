BEGIN;

-- Moderation actions the bot took that aren't link strikes (those live in twitch_link_infractions).
-- Today that is chat word rules: deleted messages, timeouts and bans.
CREATE TABLE IF NOT EXISTS twitch_mod_actions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    broadcaster_id TEXT NOT NULL CHECK (broadcaster_id <> ''),
    action_type TEXT NOT NULL CHECK (action_type IN ('word_delete', 'word_timeout', 'word_ban')),
    viewer_id TEXT NOT NULL,
    viewer_name TEXT NOT NULL,
    -- The word rule that matched, such as spam-pitch.
    detail TEXT,
    timeout_seconds INTEGER CHECK (timeout_seconds IS NULL OR timeout_seconds > 0),
    -- False when Twitch refused the action, for example because the bot lost its mod permission.
    succeeded BOOLEAN NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS twitch_mod_actions_recent_idx
    ON twitch_mod_actions (broadcaster_id, occurred_at DESC);

COMMIT;
