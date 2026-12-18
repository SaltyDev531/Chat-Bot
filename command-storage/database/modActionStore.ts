import { pool } from './database.ts';

// Every moderation action the bot takes, with the removed message's text, so the
// dashboard can list them. The Mod actions bar counts link removals from
// twitch_link_infractions and word rules from this table.
// Rows are deleted after RETENTION_DAYS.

export type ModActionType = 'link_delete' | 'link_timeout' | 'word_delete' | 'word_timeout' | 'word_ban';

const RETENTION_DAYS = 30;
const MAX_MESSAGE_LENGTH = 300;

export interface ModActionInput {
    broadcasterId: string;
    viewerId: string;
    viewerName: string;
    type: ModActionType;
    detail: string | null;
    messageText?: string | null;
    timeoutSeconds?: number;
    succeeded: boolean;
}

export interface ModActionEntry {
    id: string;
    type: ModActionType;
    viewerName: string;
    detail: string | null;
    messageText: string | null;
    timeoutSeconds: number | null;
    succeeded: boolean;
    occurredAt: string;
}

export interface WordActionCounts {
    deleted: number;
    timeouts: number;
    bans: number;
    failed: number;
}

let ready: Promise<void> | undefined;

// Created on first use, so existing databases don't need a manual migration.
// Keep this in step with migrations/007 and 008.
function ensureTable(): Promise<void> {
    ready ??= pool.query(`
        CREATE TABLE IF NOT EXISTS twitch_mod_actions (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            broadcaster_id TEXT NOT NULL CHECK (broadcaster_id <> ''),
            action_type TEXT NOT NULL CHECK (action_type IN ('link_delete', 'link_timeout', 'word_delete', 'word_timeout', 'word_ban')),
            viewer_id TEXT NOT NULL,
            viewer_name TEXT NOT NULL,
            detail TEXT,
            message_text TEXT,
            timeout_seconds INTEGER CHECK (timeout_seconds IS NULL OR timeout_seconds > 0),
            succeeded BOOLEAN NOT NULL,
            occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS twitch_mod_actions_recent_idx
            ON twitch_mod_actions (broadcaster_id, occurred_at DESC);

        -- Tables made by the first version of this feature.
        ALTER TABLE twitch_mod_actions ADD COLUMN IF NOT EXISTS message_text TEXT;
        ALTER TABLE twitch_mod_actions DROP CONSTRAINT IF EXISTS twitch_mod_actions_action_type_check;
        ALTER TABLE twitch_mod_actions ADD CONSTRAINT twitch_mod_actions_action_type_check
            CHECK (action_type IN ('link_delete', 'link_timeout', 'word_delete', 'word_timeout', 'word_ban'));
    `).then(() => undefined, (error: unknown) => {
        ready = undefined; // Try again next time instead of failing forever.
        throw error;
    });
    return ready;
}

let lastPrune = 0;

// Never throws: failing to write a record must not get in the way of moderation.
export async function recordModAction(action: ModActionInput): Promise<void> {
    try {
        await ensureTable();
        await pool.query(`
            INSERT INTO twitch_mod_actions
                (broadcaster_id, action_type, viewer_id, viewer_name, detail, message_text, timeout_seconds, succeeded)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `, [
            action.broadcasterId,
            action.type,
            action.viewerId,
            action.viewerName.slice(0, 40),
            action.detail?.slice(0, 120) ?? null,
            action.messageText?.slice(0, MAX_MESSAGE_LENGTH) ?? null,
            action.timeoutSeconds ?? null,
            action.succeeded,
        ]);

        // Old records are removed at most once an hour.
        if (Date.now() - lastPrune > 60 * 60_000) {
            lastPrune = Date.now();
            await pool.query(
                `DELETE FROM twitch_mod_actions WHERE occurred_at < NOW() - make_interval(days => $1)`,
                [RETENTION_DAYS],
            );
        }
    } catch (error: unknown) {
        console.error('[MOD] Could not record the moderation action:', error instanceof Error ? error.message : error);
    }
}

// Counts actions between two moments, which is how a stream's actions are found.
export async function countWordActions(broadcasterId: string, from: Date, to: Date | null): Promise<WordActionCounts> {
    await ensureTable();
    // Link removals are counted from twitch_link_infractions, so only link timeouts are added here.
    // Failed counts every action Twitch refused except link removals, which that table already tracks.
    const result = await pool.query<WordActionCounts>(`
        SELECT
            COUNT(*) FILTER (WHERE action_type = 'word_delete' AND succeeded)::INTEGER AS deleted,
            COUNT(*) FILTER (WHERE action_type IN ('word_timeout', 'link_timeout') AND succeeded)::INTEGER AS timeouts,
            COUNT(*) FILTER (WHERE action_type = 'word_ban' AND succeeded)::INTEGER AS bans,
            COUNT(*) FILTER (WHERE action_type <> 'link_delete' AND NOT succeeded)::INTEGER AS failed
        FROM twitch_mod_actions
        WHERE broadcaster_id = $1
            AND occurred_at >= $2
            AND ($3::TIMESTAMPTZ IS NULL OR occurred_at <= $3)
    `, [broadcasterId, from, to]);
    return result.rows[0] ?? { deleted: 0, timeouts: 0, bans: 0, failed: 0 };
}

// Every action in a stream's window, newest first.
export async function listModActions(broadcasterId: string, from: Date, to: Date | null, limit = 200): Promise<ModActionEntry[]> {
    await ensureTable();
    const result = await pool.query<{
        id: string; action_type: ModActionType; viewer_name: string; detail: string | null;
        message_text: string | null; timeout_seconds: number | null; succeeded: boolean; occurred_at: Date;
    }>(`
        SELECT id::TEXT AS id, action_type, viewer_name, detail, message_text, timeout_seconds, succeeded, occurred_at
        FROM twitch_mod_actions
        WHERE broadcaster_id = $1
            AND occurred_at >= $2
            AND ($3::TIMESTAMPTZ IS NULL OR occurred_at <= $3)
        ORDER BY occurred_at DESC, id DESC
        LIMIT $4
    `, [broadcasterId, from, to, limit]);
    return result.rows.map(row => ({
        id: row.id,
        type: row.action_type,
        viewerName: row.viewer_name,
        detail: row.detail,
        messageText: row.message_text,
        timeoutSeconds: row.timeout_seconds,
        succeeded: row.succeeded,
        occurredAt: row.occurred_at.toISOString(),
    }));
}
