import { pool } from '../../command-storage/database/database.ts';

interface RecordLinkInfractionOptions {
    sessionId: string;
    broadcasterId: string;
    viewerId: string;
    messageId: string;
}

export type RecordLinkInfractionResult = 
    | {
        status: 'recorded';
        infractionId: string;
        count: number;
      }
    | {
        status: 'duplicate';
      }
    | {
        status: 'inactive_session';
      };

interface SessionRow {
    link_reset_generation: number;
}

interface InfractionRow {
    id: string;
}

interface CountRow {
    count: number;
}

export async function recordLinkInfraction({
    sessionId,
    broadcasterId,
    viewerId,
    messageId,
}: RecordLinkInfractionOptions): Promise<RecordLinkInfractionResult> {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const sessionResult = await client.query<SessionRow>(
            `
                SELECT link_reset_generation
                FROM twitch_moderation_sessions
                WHERE id = $1
                    AND broadcaster_id = $2
                    AND ended_at IS NULL
                    AND offline_since IS NULL
                FOR UPDATE
            `,
            [sessionId, broadcasterId],
        );

        const session = sessionResult.rows[0];

        if (!session) {
            await client.query('COMMIT');

            return { status: 'inactive_session' };
        }

        const inserted = await client.query<InfractionRow>(
            `
                INSERT INTO twitch_link_infractions (
                    session_id,
                    broadcaster_id,
                    viewer_id,
                    message_id,
                    reset_generation
                )
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (broadcaster_id, message_id)
                DO NOTHING
                RETURNING id::TEXT AS id
            `,
            [
                sessionId,
                broadcasterId,
                viewerId,
                messageId,
                session.link_reset_generation,
            ],
        );

        const infraction = inserted.rows[0];

        if (!infraction) {
            await client.query('COMMIT');

            return { status: 'duplicate' };
        }

        const countResult = await client.query<CountRow>(
            `
                SELECT COUNT(*)::INTEGER AS count
                FROM twitch_link_infractions
                WHERE session_id = $1
                    AND reset_generation = $2
                    AND viewer_id = $3
            `,
            [
                sessionId,
                session.link_reset_generation,
                viewerId,
            ],
        );

        const count = countResult.rows[0]?.count;

        if (count === undefined) {
            throw new Error('Could not read link infraction count.');
        }

        await client.query('COMMIT');

        return {
            status: 'recorded',
            infractionId: infraction.id,
            count,
        };
    } catch (error: unknown) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function markLinkInfractionDeletion(
    infractionId: string,
    outcome: 'succeeded' | 'failed',
): Promise<void> {
    const result = await pool.query(
        `
            UPDATE twitch_link_infractions
            SET deletion_status = $2,
                deletion_attempted_at = NOW(),
                deleted_at = CASE
                    WHEN $2 = 'succeeded' THEN NOW()
                    ELSE NULL
                END
            WHERE id = $1
                AND deletion_status = 'pending'
            RETURNING id
        `,
        [infractionId, outcome],
    );

    if (result.rows.length === 0) {
        throw new Error(
            `Infraction ${infractionId} was not found or ` +
            'its deletion outcome was already recorded.',
        );
    }
}