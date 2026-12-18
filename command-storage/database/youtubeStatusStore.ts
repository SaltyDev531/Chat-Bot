import { pool } from './database.ts';

// The YouTube process saves its status here so the dashboard can show it
// without spending any YouTube quota of its own.

export type YouTubeState = 'offline' | 'live' | 'paused';

export interface YouTubeStatus {
    channelId: string;
    state: YouTubeState;
    videoId: string | null;
    startedAt: Date | null;
    quotaUsed: number;
    quotaBudget: number;
    // How long until the next update. The dashboard uses this to spot a stopped process.
    nextUpdateSeconds: number;
}

let ready: Promise<void> | undefined;

// Created on first use, so existing databases don't need a manual migration.
function ensureTable(): Promise<void> {
    ready ??= pool.query(`
        CREATE TABLE IF NOT EXISTS youtube_status (
            channel_id TEXT PRIMARY KEY,
            state TEXT NOT NULL CHECK (state IN ('offline', 'live', 'paused')),
            video_id TEXT,
            started_at TIMESTAMPTZ,
            quota_used INTEGER NOT NULL DEFAULT 0,
            quota_budget INTEGER NOT NULL DEFAULT 0,
            next_update_seconds INTEGER NOT NULL DEFAULT 300,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `).then(() => undefined);
    return ready;
}

export async function saveYouTubeStatus(status: YouTubeStatus): Promise<void> {
    await ensureTable();
    await pool.query(
        `
            INSERT INTO youtube_status
                (channel_id, state, video_id, started_at, quota_used, quota_budget, next_update_seconds, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
            ON CONFLICT (channel_id) DO UPDATE SET
                state = EXCLUDED.state,
                video_id = EXCLUDED.video_id,
                started_at = EXCLUDED.started_at,
                quota_used = EXCLUDED.quota_used,
                quota_budget = EXCLUDED.quota_budget,
                next_update_seconds = EXCLUDED.next_update_seconds,
                updated_at = NOW()
        `,
        [
            status.channelId,
            status.state,
            status.videoId,
            status.startedAt,
            status.quotaUsed,
            status.quotaBudget,
            Math.max(1, Math.round(status.nextUpdateSeconds)),
        ],
    );
}
