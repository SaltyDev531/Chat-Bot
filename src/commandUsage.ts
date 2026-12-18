import { pool } from '../command-storage/database/database.ts';

export interface SavedCommandUse {
    commandName: string;
    invokedAs: string;
}

export async function recordStreamCommandUse(
    broadcasterId: string,
    streamId: string,
    messageId: string,
    use: SavedCommandUse,
): Promise<void> {
    await pool.query(
        `
            INSERT INTO twitch_stream_command_uses (
                broadcaster_id, twitch_stream_id, message_id, command_name, invoked_as
            )
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (broadcaster_id, twitch_stream_id, message_id) DO NOTHING
        `,
        [broadcasterId, streamId, messageId, use.commandName, use.invokedAs],
    );
}

interface TopCommandRow {
    command_name: string;
    total: string;
    direct_uses: string;
    aliases: string | null;
}

export async function getTopStreamCommands(
    broadcasterId: string,
    streamId: string,
): Promise<string[]> {
    const result = await pool.query<TopCommandRow>(
        `
            WITH counts AS (
                SELECT u.command_name, u.invoked_as, COUNT(*) AS uses
                FROM twitch_stream_command_uses AS u
                WHERE u.broadcaster_id = $1 AND u.twitch_stream_id = $2
                GROUP BY u.command_name, u.invoked_as
            )
            SELECT command_name, SUM(uses)::TEXT AS total,
                COALESCE(SUM(uses) FILTER (WHERE invoked_as = command_name), 0)::TEXT
                    AS direct_uses,
                STRING_AGG('!' || invoked_as || ' x' || uses, ', ' ORDER BY uses DESC, invoked_as)
                    FILTER (WHERE invoked_as <> command_name) AS aliases
            FROM counts
            GROUP BY command_name
            ORDER BY SUM(uses) DESC, command_name
            LIMIT 5
        `,
        [broadcasterId, streamId],
    );

    return result.rows.map((row, index) =>
        `    ${index + 1}. !${row.command_name}: ${row.total} total` +
        (row.aliases ? ` (${row.direct_uses} direct; ${row.aliases})` : ''),
    );
}
