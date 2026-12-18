import type { ApiClient } from '@twurple/api';

import { pool } from '../../command-storage/database/database.ts';
import { printStreamRecap } from './streamRecap.ts';

interface GetStreamSessionOptions {
    apiClient: ApiClient;
    broadcasterId: string;
}

export interface ActiveStreamSession {
    sessionId: string;
    twitchStreamId: string;
}

interface SessionRow {
    id: string;
    twitch_stream_id: string;
}

export async function getActiveStreamSession({
    apiClient,
    broadcasterId,
}: GetStreamSessionOptions): Promise<ActiveStreamSession | null> {
    if (!broadcasterId.trim()) {
        throw new Error(
            'Cannot resolve stream session: missing broadcaster ID.',
        );
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Serialize session resolution for this channel.
        // All session lifecycle functions must use this same lock key.
        await client.query(
            `
                SELECT pg_advisory_xact_lock(
                    hashtextextended($1::TEXT, 0)
                )
            `,
            [`twitch-moderation-session:${broadcasterId}`],
        );

        // Query Twitch after obtaining the lock so simultaneous
        // callers do not apply stream observations out of order.
        // If this fails, the transaction rolls back.
        const user = await apiClient.users.getUserById(
            broadcasterId,
        );

        if (!user) {
            throw new Error(
                'Cannot resolve stream session: broadcaster not found.',
            );
        }

        const stream = await user.getStream();

        const existingResult = await client.query<SessionRow>(
            `
                SELECT
                    id::TEXT AS id,
                    twitch_stream_id
                FROM twitch_moderation_sessions
                WHERE broadcaster_id = $1
                  AND ended_at IS NULL
                FOR UPDATE
            `,
            [broadcasterId],
        );

        const existing = existingResult.rows[0];

        if (!stream) {
            if (existing) {
                await client.query(
                    `
                        UPDATE twitch_moderation_sessions
                        SET offline_since = COALESCE(
                            offline_since,
                            NOW()
                        )
                        WHERE id = $1
                    `,
                    [existing.id],
                );
            }

            await client.query('COMMIT');

            return null;
        }

        if (
            existing &&
            existing.twitch_stream_id === stream.id
        ) {
            await client.query(
                `
                    UPDATE twitch_moderation_sessions
                    SET offline_since = NULL
                    WHERE id = $1
                `,
                [existing.id],
            );

            await client.query('COMMIT');

            return {
                sessionId: existing.id,
                twitchStreamId: stream.id,
            };
        }

        // A different stream replaces the previous open session.
        if (existing) {
            await client.query(
                `
                    UPDATE twitch_moderation_sessions
                    SET ended_at = COALESCE(offline_since, NOW())
                    WHERE id = $1
                `,
                [existing.id],
            );
        }

        const createdResult = await client.query<SessionRow>(
            `
                INSERT INTO twitch_moderation_sessions (
                    broadcaster_id,
                    twitch_stream_id,
                    started_at
                )
                VALUES ($1, $2, $3)
                RETURNING
                    id::TEXT AS id,
                    twitch_stream_id
            `,
            [
                broadcasterId,
                stream.id,
                stream.startDate,
            ],
        );

        const created = createdResult.rows[0];

        if (!created) {
            throw new Error(
                'Could not create the moderation session.',
            );
        }

        await client.query('COMMIT');

        return {
            sessionId: created.id,
            twitchStreamId: created.twitch_stream_id,
        };
    } catch (error: unknown) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function deletePastLinkInfractions(
    broadcasterId: string,
    activeSessionId: string,
): Promise<number> {
    const result = await pool.query(
        `
            DELETE FROM twitch_link_infractions AS i
            USING twitch_moderation_sessions AS old_session
            WHERE i.session_id = old_session.id
              AND i.broadcaster_id = $1
              AND old_session.broadcaster_id = $1
              AND old_session.id <> $2
              AND old_session.ended_at IS NOT NULL
              AND EXISTS (
                  SELECT 1
                  FROM twitch_moderation_sessions AS active_session
                  WHERE active_session.id = $2
                    AND active_session.broadcaster_id = $1
                    AND active_session.ended_at IS NULL
                    AND active_session.offline_since IS NULL
              )
        `,
        [broadcasterId, activeSessionId],
    );

    return result.rowCount ?? 0;
}

export function watchStreamStatus(apiClient: ApiClient, channel: string): void {
    const login = channel.replace(/^#/, '');
    let broadcasterId: string | undefined;
    let previousStreamId: string | null | undefined;
    let checking = false;

    async function check(): Promise<void> {
        if (checking) return;
        checking = true;

        try {
            if (!broadcasterId) {
                const broadcaster = await apiClient.users.getUserByName(login);
                if (!broadcaster) throw new Error(`Twitch channel not found: ${login}`);
                broadcasterId = broadcaster.id;
            }

            const session = await getActiveStreamSession({ apiClient, broadcasterId });
            if (!session) {
                if (previousStreamId === undefined) {
                    console.log(`[STREAM] ${login} is offline.`);
                } else if (previousStreamId !== null) {
                    console.log(`[STREAM] ${login} went offline (stream ${previousStreamId}).`);
                    await printStreamRecap(login, broadcasterId, previousStreamId);
                }
                previousStreamId = null;
                return;
            }

            if (session.twitchStreamId === previousStreamId) return;

            // Twitch may report a new stream before we observe an offline poll.
            if (typeof previousStreamId === 'string') {
                await printStreamRecap(login, broadcasterId, previousStreamId);
                previousStreamId = null;
            }

            const result = await pool.query<{ strike_count: string }>(
                `
                    SELECT COUNT(i.id)::TEXT AS strike_count
                    FROM twitch_moderation_sessions AS s
                    LEFT JOIN twitch_link_infractions AS i
                        ON i.session_id = s.id
                        AND i.reset_generation = s.link_reset_generation
                    WHERE s.id = $1
                      AND s.ended_at IS NULL
                      AND s.offline_since IS NULL
                    GROUP BY s.id
                `,
                [session.sessionId],
            );
            const count = result.rows[0]?.strike_count;
            if (count === undefined) return;

            // Keep infractions available for the recap before clearing old sessions.
            const removed = await deletePastLinkInfractions(broadcasterId, session.sessionId);
            if (removed > 0) {
                console.log(`[STREAM] Removed ${removed} past link infraction(s) for ${login}.`);
            }

            const status = previousStreamId === undefined ? 'is live' : 'went live';
            console.log(`[STREAM] ${login} ${status} (stream ${session.twitchStreamId}).`);
            console.log(
                `[STREAM] Verified active link strikes: ${count}. ` +
                (count === '0' ? 'No strikes in this session.' : 'Existing strikes kept.'),
            );
            previousStreamId = session.twitchStreamId;
        } catch (error: unknown) {
            console.error(`[STREAM] Could not verify stream status for ${login}:`, error);
        } finally {
            checking = false;
        }
    }

    void check();
    setInterval(() => void check(), 30_000).unref();
}
