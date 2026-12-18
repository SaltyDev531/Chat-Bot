BEGIN;

CREATE TABLE commands (
    name TEXT PRIMARY KEY,
    response TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE command_aliases (
    alias TEXT PRIMARY KEY,
    command_name TEXT NOT NULL REFERENCES commands (name) ON DELETE CASCADE
);

CREATE TABLE twitch_auth_tokens (
    client_id TEXT NOT NULL,
    bot_username TEXT NOT NULL,
    twitch_user_id TEXT NOT NULL,
    token_data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, bot_username)
);

COMMIT;
