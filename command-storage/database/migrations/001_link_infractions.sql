BEGIN;

CREATE TABLE
    twitch_moderation_sessions (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        broadcaster_id TEXT NOT NULL CHECK (broadcaster_id <> ''),
        twitch_stream_id TEXT NOT NULL,
        CHECK (twitch_stream_id <> ''),
        started_at TIMESTAMPTZ NOT NULL,
        offline_since TIMESTAMPTZ,
        ended_at TIMESTAMPTZ,
        link_reset_generation INTEGER NOT NULL DEFAULT 0 CHECK (link_reset_generation >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW (),
        CONSTRAINT twitch_mod_session_stream_unique UNIQUE (broadcaster_id, twitch_stream_id),
        CONSTRAINT twitch_mod_session_channel_unique UNIQUE (id, broadcaster_id),
        CONSTRAINT twitch_mod_session_end_order CHECK (
            ended_at IS NULL
            OR ended_at >= started_at
        ),
        CONSTRAINT twitch_mod_session_offline_order CHECK (
            offline_since IS NULL
            OR offline_since >= started_at
        )
    );

CREATE UNIQUE INDEX twitch_mod_one_open_session_idx ON twitch_moderation_sessions (broadcaster_id)
WHERE
    ended_at IS NULL;

CREATE TABLE
    twitch_link_infractions (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        session_id BIGINT NOT NULL,
        broadcaster_id TEXT NOT NULL CHECK (broadcaster_id <> ''),
        viewer_id TEXT NOT NULL CHECK (viewer_id <> ''),
        message_id TEXT NOT NULL CHECK (message_id <> ''),
        reset_generation INTEGER NOT NULL CHECK (reset_generation >= 0),
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW (),
        deletion_status TEXT NOT NULL DEFAULT 'pending' CHECK (
            deletion_status IN ('pending', 'succeeded', 'failed')
        ),
        deletion_attempted_at TIMESTAMPTZ,
        deleted_at TIMESTAMPTZ,
        CONSTRAINT twitch_link_infraction_session_fk FOREIGN KEY (session_id, broadcaster_id) REFERENCES twitch_moderation_sessions (id, broadcaster_id) ON DELETE RESTRICT,
        CONSTRAINT twitch_link_infraction_message_unique UNIQUE (broadcaster_id, message_id),
        CONSTRAINT twitch_link_infraction_deletion_result CHECK (
            (
                deletion_status = 'pending'
                AND deletion_attempted_at IS NULL
                AND deleted_at IS NULL
            )
            OR (
                deletion_status = 'failed'
                AND deletion_attempted_at IS NOT NULL
                AND deleted_at IS NULL
            )
            OR (
                deletion_status = 'succeeded'
                AND deletion_attempted_at IS NOT NULL
                AND deleted_at IS NOT NULL
            )
        )
    );

CREATE INDEX twitch_link_infractions_count_idx ON twitch_link_infractions (session_id, reset_generation, viewer_id);

COMMIT;