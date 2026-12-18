BEGIN;

CREATE TABLE youtube_auth_tokens (
    client_id TEXT PRIMARY KEY,
    bot_channel_id TEXT NOT NULL,
    bot_channel_title TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
