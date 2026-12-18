import { pool } from './database.ts';
import type { SavedCommandUse } from '../../src/commandUsage.ts';

// Saved-command uses in YouTube chat, one row per message, grouped by live video.

let ready: Promise<void> | undefined;

// Created on first use, so existing databases don't need a manual migration.
export function ensureYouTubeCommandUsesTable(): Promise<void> {
    ready ??= pool.query(`
        CREATE TABLE IF NOT EXISTS youtube_stream_command_uses (
            channel_id TEXT NOT NULL,
            video_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            command_name TEXT NOT NULL,
            invoked_as TEXT NOT NULL,
            used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (channel_id, video_id, message_id)
        )
    `).then(() => undefined);
    return ready;
}

export async function recordYouTubeCommandUse(
    channelId: string,
    videoId: string,
    messageId: string,
    use: SavedCommandUse,
): Promise<void> {
    await ensureYouTubeCommandUsesTable();
    await pool.query(
        `
            INSERT INTO youtube_stream_command_uses (channel_id, video_id, message_id, command_name, invoked_as)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT DO NOTHING
        `,
        [channelId, videoId, messageId, use.commandName, use.invokedAs],
    );
}
