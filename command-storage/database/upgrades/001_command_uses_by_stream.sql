-- Upgrade for older installs whose twitch_stream_command_uses table uses session_id.
-- Converts it to the current layout (broadcaster_id, twitch_stream_id) and keeps every row.
-- Safe to run more than once: it does nothing if the table is already current.
--
-- Run with:
--   psql -h 127.0.0.1 -U <user> -d <database> -v ON_ERROR_STOP=1 \
--     -f command-storage/database/upgrades/001_command_uses_by_stream.sql

BEGIN;

DO $$
DECLARE
    old_rows BIGINT;
    new_rows BIGINT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'twitch_stream_command_uses'
          AND column_name = 'session_id'
    ) THEN
        RAISE NOTICE 'twitch_stream_command_uses is already up to date. Nothing to do.';
        RETURN;
    END IF;

    -- Keep a copy of the old table in case anything needs checking later.
    DROP TABLE IF EXISTS twitch_stream_command_uses_legacy_backup;
    CREATE TABLE twitch_stream_command_uses_legacy_backup AS
        SELECT * FROM twitch_stream_command_uses;

    CREATE TABLE twitch_stream_command_uses_new (
        broadcaster_id TEXT NOT NULL,
        twitch_stream_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        command_name TEXT NOT NULL,
        invoked_as TEXT NOT NULL,
        PRIMARY KEY (broadcaster_id, twitch_stream_id, message_id)
    );

    -- Each old row points at a stream session, which already stores the broadcaster and stream.
    INSERT INTO twitch_stream_command_uses_new
        (broadcaster_id, twitch_stream_id, message_id, command_name, invoked_as)
    SELECT s.broadcaster_id, s.twitch_stream_id, u.message_id, u.command_name, u.invoked_as
    FROM twitch_stream_command_uses AS u
    JOIN twitch_moderation_sessions AS s ON s.id = u.session_id
    ON CONFLICT DO NOTHING;

    SELECT COUNT(*) INTO old_rows FROM twitch_stream_command_uses;
    SELECT COUNT(*) INTO new_rows FROM twitch_stream_command_uses_new;
    IF new_rows <> old_rows THEN
        RAISE EXCEPTION 'Copied % of % rows. Nothing was changed.', new_rows, old_rows;
    END IF;

    DROP TABLE twitch_stream_command_uses;
    ALTER TABLE twitch_stream_command_uses_new RENAME TO twitch_stream_command_uses;
    ALTER TABLE twitch_stream_command_uses
        RENAME CONSTRAINT twitch_stream_command_uses_new_pkey TO twitch_stream_command_uses_pkey;

    RAISE NOTICE 'Upgraded twitch_stream_command_uses: % rows kept. Old copy saved as twitch_stream_command_uses_legacy_backup.', new_rows;
END
$$;

COMMIT;
