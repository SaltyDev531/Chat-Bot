import { pool } from '../../command-storage/database/database.ts';

interface RecapRow {
    duration_seconds: number;
    infractions: string;
    viewers: string;
    deleted: string;
    failed: string;
    pending: string;
}

export async function printStreamRecap(
    login: string,
    broadcasterId: string,
    streamId: string,
): Promise<void> {
    const result = await pool.query<RecapRow>(
        `
            SELECT
                FLOOR(EXTRACT(EPOCH FROM (
                    COALESCE(s.ended_at, s.offline_since) - s.started_at
                )))::INTEGER AS duration_seconds,
                COUNT(i.id)::TEXT AS infractions,
                COUNT(DISTINCT i.viewer_id)::TEXT AS viewers,
                COUNT(*) FILTER (WHERE i.deletion_status = 'succeeded')::TEXT AS deleted,
                COUNT(*) FILTER (WHERE i.deletion_status = 'failed')::TEXT AS failed,
                COUNT(*) FILTER (WHERE i.deletion_status = 'pending')::TEXT AS pending
            FROM twitch_moderation_sessions AS s
            LEFT JOIN twitch_link_infractions AS i ON i.session_id = s.id
            WHERE s.broadcaster_id = $1 AND s.twitch_stream_id = $2
              AND COALESCE(s.ended_at, s.offline_since) IS NOT NULL
            GROUP BY s.id
        `,
        [broadcasterId, streamId],
    );

    const recap = result.rows[0];
    if (!recap) throw new Error(`No ended or offline stream session for ${streamId}.`);

    const seconds = recap.duration_seconds;
    const duration = [
        Math.floor(seconds / 3600),
        Math.floor(seconds / 60) % 60,
        seconds % 60,
    ].map((part) => String(part).padStart(2, '0')).join(':');

    console.log([
        `[RECAP] ${login} | stream ${streamId}`,
        `  Duration (approx.): ${duration}`,
        `  Link infractions: ${recap.infractions} across ${recap.viewers} viewer(s)`,
        `  Link deletions: ${recap.deleted} succeeded, ${recap.failed} failed, ${recap.pending} pending`,
    ].join('\n'));
}