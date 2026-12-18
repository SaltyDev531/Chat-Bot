import { pool } from '../../command-storage/database/database.ts';
import { listModActions, type ModActionEntry } from '../../command-storage/database/modActionStore.ts';

// Every moderation action the bot took in the current or most recent stream.
// A new stream starts a new list, so this clears itself each time you go live.

export interface ModActionList {
    // The stream this list belongs to, or null if the bot has never recorded one.
    streamStartedAt: string | null;
    streamEndedAt: string | null;
    actions: ModActionEntry[];
}

export async function getModActionList(): Promise<ModActionList> {
    const result = await pool.query<{
        broadcaster_id: string; started_at: Date; ended_at: Date | null; offline_since: Date | null;
    }>(`
        SELECT broadcaster_id, started_at, ended_at, offline_since
        FROM twitch_moderation_sessions
        ORDER BY started_at DESC
        LIMIT 1
    `);
    const session = result.rows[0];
    if (!session) return { streamStartedAt: null, streamEndedAt: null, actions: [] };

    const end = session.ended_at ?? session.offline_since;
    // A little grace after the stream ends, for actions that finish as it closes.
    const to = end ? new Date(end.getTime() + 60_000) : null;

    return {
        streamStartedAt: session.started_at.toISOString(),
        streamEndedAt: end?.toISOString() ?? null,
        actions: await listModActions(session.broadcaster_id, session.started_at, to),
    };
}
