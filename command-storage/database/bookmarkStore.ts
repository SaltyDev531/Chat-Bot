import { pool } from './database.ts';

// Permanent record of every !bookmark. Twitch removes VODs and their markers
// after a while, so the dashboard reads from this table instead.

export const MAX_NOTE_LENGTH = 140;

export interface NewBookmark {
    broadcasterId: string;
    twitchStreamId: string | null;
    streamTitle: string | null;
    streamGame: string | null;
    streamStartedAt: Date | null;
    note: string;
    createdById: string | null;
    createdByName: string;
    positionSeconds: number | null;
    twitchMarkerId: string | null;
    markerCreated: boolean;
}

export interface StoredBookmark {
    id: string;
    twitchStreamId: string | null;
    streamTitle: string | null;
    streamGame: string | null;
    streamStartedAt: string | null;
    note: string;
    createdByName: string;
    positionSeconds: number | null;
    markerCreated: boolean;
    createdAt: string;
}

interface BookmarkRow {
    id: string;
    twitch_stream_id: string | null;
    stream_title: string | null;
    stream_game: string | null;
    stream_started_at: Date | null;
    note: string;
    created_by_name: string;
    position_seconds: number | null;
    marker_created: boolean;
    created_at: Date;
}

let ready: Promise<void> | undefined;

// Created on first use, so existing databases don't need a manual migration.
// Keep this in step with migrations/006_twitch_bookmarks.sql.
function ensureTable(): Promise<void> {
    ready ??= pool.query(`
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
            position_seconds INTEGER CHECK (position_seconds IS NULL OR position_seconds >= 0),
            twitch_marker_id TEXT,
            marker_created BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS twitch_bookmarks_recent_idx
            ON twitch_bookmarks (broadcaster_id, created_at DESC);
    `).then(() => undefined, (error: unknown) => {
        ready = undefined; // Try again next time instead of failing forever.
        throw error;
    });
    return ready;
}

function toStored(row: BookmarkRow): StoredBookmark {
    return {
        id: row.id,
        twitchStreamId: row.twitch_stream_id,
        streamTitle: row.stream_title,
        streamGame: row.stream_game,
        streamStartedAt: row.stream_started_at?.toISOString() ?? null,
        note: row.note,
        createdByName: row.created_by_name,
        positionSeconds: row.position_seconds,
        markerCreated: row.marker_created,
        createdAt: row.created_at.toISOString(),
    };
}

export function cleanNote(raw: string): string {
    return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_LENGTH);
}

export async function saveBookmark(bookmark: NewBookmark): Promise<StoredBookmark> {
    await ensureTable();
    const result = await pool.query<BookmarkRow>(`
        INSERT INTO twitch_bookmarks (
            broadcaster_id, twitch_stream_id, stream_title, stream_game, stream_started_at,
            note, created_by_id, created_by_name, position_seconds, twitch_marker_id, marker_created
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING id::TEXT AS id, twitch_stream_id, stream_title, stream_game, stream_started_at,
            note, created_by_name, position_seconds, marker_created, created_at
    `, [
        bookmark.broadcasterId,
        bookmark.twitchStreamId,
        bookmark.streamTitle,
        bookmark.streamGame,
        bookmark.streamStartedAt,
        cleanNote(bookmark.note),
        bookmark.createdById,
        bookmark.createdByName,
        bookmark.positionSeconds === null ? null : Math.max(0, Math.round(bookmark.positionSeconds)),
        bookmark.twitchMarkerId,
        bookmark.markerCreated,
    ]);
    return toStored(result.rows[0]!);
}

// Newest first. The limit keeps the dashboard quick on a Raspberry Pi.
export async function listBookmarks(broadcasterId: string, limit = 500): Promise<StoredBookmark[]> {
    await ensureTable();
    const result = await pool.query<BookmarkRow>(`
        SELECT id::TEXT AS id, twitch_stream_id, stream_title, stream_game, stream_started_at,
            note, created_by_name, position_seconds, marker_created, created_at
        FROM twitch_bookmarks
        WHERE broadcaster_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
    `, [broadcasterId, limit]);
    return result.rows.map(toStored);
}

export async function countBookmarks(broadcasterId: string): Promise<number> {
    await ensureTable();
    const result = await pool.query<{ count: number }>(
        'SELECT COUNT(*)::INTEGER AS count FROM twitch_bookmarks WHERE broadcaster_id = $1',
        [broadcasterId],
    );
    return result.rows[0]?.count ?? 0;
}

export async function updateBookmarkNote(broadcasterId: string, id: string, note: string): Promise<boolean> {
    await ensureTable();
    const cleaned = cleanNote(note);
    if (!cleaned) return false;
    const result = await pool.query(
        'UPDATE twitch_bookmarks SET note = $3 WHERE broadcaster_id = $1 AND id = $2::BIGINT',
        [broadcasterId, id, cleaned],
    );
    return (result.rowCount ?? 0) > 0;
}

export async function deleteBookmark(broadcasterId: string, id: string): Promise<boolean> {
    await ensureTable();
    const result = await pool.query(
        'DELETE FROM twitch_bookmarks WHERE broadcaster_id = $1 AND id = $2::BIGINT',
        [broadcasterId, id],
    );
    return (result.rowCount ?? 0) > 0;
}
