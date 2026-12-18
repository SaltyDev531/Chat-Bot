BEGIN;

CREATE TABLE twitch_regulars (
    broadcaster_id TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    granted_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    PRIMARY KEY (broadcaster_id, viewer_id),
    CHECK (granted_at IS NOT NULL OR revoked_at IS NOT NULL)
);

CREATE TABLE twitch_regular_participation (
    broadcaster_id TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    twitch_stream_id TEXT NOT NULL,
    stream_started_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (broadcaster_id, viewer_id, twitch_stream_id)
);

CREATE INDEX twitch_regular_participation_expiry_idx
    ON twitch_regular_participation (broadcaster_id, stream_started_at);

COMMIT;
