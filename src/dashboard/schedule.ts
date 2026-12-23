// The weekly stream schedule: saved in PostgreSQL and kept as one Discord message per week.

import { pool } from '../../command-storage/database/database.ts';
import { discord, DiscordError } from './discord.ts';

const MAX_STREAMS = 7;
const MAX_NOTES = 1500;
const MAX_MESSAGE = 2000;

interface Stream {
    at: number; // Unix seconds, so Discord shows it in each viewer's time zone.
    title: string;
}

interface Schedule {
    week: string; // YYYY-MM-DD
    weekAt: number;
    streams: Stream[];
    notes: string;
    ping: boolean;
}

interface Row {
    data: Schedule;
    channel_id: string;
    message_id: string;
}

function settings() {
    const id = (value: string | undefined) => (/^\d{5,25}$/.test(value?.trim() ?? '') ? value!.trim() : undefined);
    return {
        token: process.env.DISCORD_BOT_TOKEN?.trim(),
        channelId: id(process.env.DISCORD_SCHEDULE_CHANNEL_ID) ?? id(process.env.DISCORD_ANNOUNCE_CHANNEL_ID),
        roleId: id(process.env.DISCORD_SCHEDULE_ROLE_ID),
    };
}

let table: Promise<unknown> | undefined;
function ensureTable(): Promise<unknown> {
    table ??= pool.query(`
        CREATE TABLE IF NOT EXISTS discord_schedules (
            week TEXT PRIMARY KEY,
            data JSONB NOT NULL,
            channel_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            updated_by TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `).catch((error: unknown) => {
        table = undefined;
        throw error;
    });
    return table;
}

async function findWeek(week: string): Promise<Row | undefined> {
    await ensureTable();
    const result = await pool.query<Row>('SELECT data, channel_id, message_id FROM discord_schedules WHERE week = $1', [week]);
    return result.rows[0];
}

const isWeek = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isTime = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) < 4_102_444_800;

function parse(body: unknown): Schedule | string {
    const input = (body ?? {}) as Partial<Schedule>;
    if (!isWeek(input.week) || !isTime(input.weekAt)) return 'Pick the week first.';
    if (!Array.isArray(input.streams) || input.streams.length > MAX_STREAMS) return `Add up to ${MAX_STREAMS} streams.`;
    const streams: Stream[] = [];
    for (const stream of input.streams) {
        if (!isTime(stream?.at)) return 'Every stream needs a date and a time.';
        const title = typeof stream.title === 'string' ? stream.title.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
        streams.push({ at: stream.at, title });
    }
    streams.sort((a, b) => a.at - b.at);
    const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
    if (notes.length > MAX_NOTES) return `Keep the notes under ${MAX_NOTES} characters.`;
    // Save only may be empty: that is how a week gets cleared from !schedule.
    const saveOnly = (body as { post?: unknown }).post === false;
    if (!streams.length && !notes && !saveOnly) return 'Add a stream or a note first.';
    return { week: input.week, weekAt: input.weekAt, streams, notes, ping: input.ping === true };
}

export function buildSchedule(schedule: Schedule, roleId?: string): string {
    const parts = [
        `**Schedule for the week of <t:${schedule.weekAt}:d> (times are approximate and dates may change)**`,
        ...schedule.streams.map(s => `<t:${s.at}:d> @ <t:${s.at}:t>${s.title ? ` - ${s.title}` : ''}`),
    ];
    const bullets = schedule.notes.split('\n').map(line => line.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
    if (bullets.length) parts.push(`Few agenda points:\n${bullets.map(line => `- ${line}`).join('\n')}`);
    const body = parts.join('\n\n');
    return schedule.ping && roleId ? `<@&${roleId}>\n\n${body}` : body;
}

export async function getSchedule(week: string | null) {
    const { token, channelId, roleId } = settings();
    const saved = isWeek(week) ? await findWeek(week) : undefined;
    return {
        ready: Boolean(token && channelId),
        hasRole: Boolean(roleId),
        schedule: saved?.data ?? null,
        // A saved week in a different channel gets a new message there.
        posted: Boolean(saved && saved.channel_id === channelId),
    };
}

async function publish(body: unknown, user: string): Promise<{ ok: boolean; message: string }> {
    const schedule = parse(body);
    if (typeof schedule === 'string') return { ok: false, message: schedule };

    // Save only: !schedule sees it, Discord doesn't. An existing post is remembered for later updates.
    if ((body as { post?: unknown }).post === false) {
        await ensureTable();
        await pool.query(
            `INSERT INTO discord_schedules (week, data, channel_id, message_id, updated_by)
             VALUES ($1, $2, '', '', $3)
             ON CONFLICT (week) DO UPDATE SET data = $2, updated_by = $3, updated_at = NOW()`,
            [schedule.week, JSON.stringify(schedule), user],
        );
        return { ok: true, message: 'Saved. Nothing was sent to Discord.' };
    }

    const { token, channelId, roleId } = settings();
    if (!token || !channelId) return { ok: false, message: 'Discord is not set up.' };

    const content = buildSchedule(schedule, roleId);
    if (content.length > MAX_MESSAGE) return { ok: false, message: 'That is too long for one Discord message. Shorten the notes.' };
    // Only the schedule role can ever be pinged. Editing a message doesn't notify anyone again.
    const message = { content, allowed_mentions: { parse: [], roles: schedule.ping && roleId ? [roleId] : [] } };

    const saved = await findWeek(schedule.week);
    let messageId = saved && saved.channel_id === channelId ? saved.message_id : undefined;
    let edited = false;
    if (messageId) {
        try {
            await discord(token, `/channels/${channelId}/messages/${messageId}`, message, 'PATCH');
            edited = true;
        } catch (error: unknown) {
            // Someone deleted the old post, so make a new one.
            if (!(error instanceof DiscordError && error.status === 404)) throw error;
        }
    }
    if (!edited) {
        messageId = (await discord<{ id: string }>(token, `/channels/${channelId}/messages`, message)).id;
    }

    await pool.query(
        `INSERT INTO discord_schedules (week, data, channel_id, message_id, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (week) DO UPDATE SET data = $2, channel_id = $3, message_id = $4, updated_by = $5, updated_at = NOW()`,
        [schedule.week, JSON.stringify(schedule), channelId, messageId, user],
    );
    return { ok: true, message: edited ? 'Updated the schedule post.' : 'Posted the schedule.' };
}

// One at a time, so two quick saves can't create two posts for the same week.
let queue: Promise<unknown> = Promise.resolve();
export function saveSchedule(body: unknown, user: string): Promise<{ ok: boolean; message: string }> {
    const run = queue.then(() => publish(body, user)).catch((error: unknown) => {
        console.error('[DASHBOARD] Could not save the schedule:', error);
        return { ok: false, message: error instanceof DiscordError ? error.message : 'Could not save the schedule. Check the dashboard log.' };
    });
    queue = run;
    return run;
}
