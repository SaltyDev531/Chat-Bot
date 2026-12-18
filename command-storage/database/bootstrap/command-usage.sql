BEGIN;

CREATE TABLE twitch_stream_command_uses (
    broadcaster_id TEXT NOT NULL,
    twitch_stream_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    command_name TEXT NOT NULL,
    invoked_as TEXT NOT NULL,
    PRIMARY KEY (broadcaster_id, twitch_stream_id, message_id)
);

COMMIT;
