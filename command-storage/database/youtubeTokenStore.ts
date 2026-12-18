import { pool } from './database.ts';

export interface StoredYouTubeToken {
    botChannelId: string;
    botChannelTitle: string;
    refreshToken: string;
}

export async function loadYouTubeToken(clientId: string): Promise<StoredYouTubeToken | undefined> {
    const result = await pool.query<{
        bot_channel_id: string;
        bot_channel_title: string;
        refresh_token: string;
    }>(
        `
            SELECT bot_channel_id, bot_channel_title, refresh_token
            FROM youtube_auth_tokens
            WHERE client_id = $1
        `,
        [clientId],
    );

    const row = result.rows[0];
    if (!row) return undefined;

    return {
        botChannelId: row.bot_channel_id,
        botChannelTitle: row.bot_channel_title,
        refreshToken: row.refresh_token,
    };
}

export async function saveYouTubeToken(clientId: string, token: StoredYouTubeToken): Promise<void> {
    await pool.query(
        `
            INSERT INTO youtube_auth_tokens (client_id, bot_channel_id, bot_channel_title, refresh_token)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (client_id)
            DO UPDATE SET
                bot_channel_id = EXCLUDED.bot_channel_id,
                bot_channel_title = EXCLUDED.bot_channel_title,
                refresh_token = EXCLUDED.refresh_token,
                updated_at = NOW()
        `,
        [clientId, token.botChannelId, token.botChannelTitle, token.refreshToken],
    );
}
