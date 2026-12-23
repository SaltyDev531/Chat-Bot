// !schedule: the next few streams saved on the dashboard's Schedule tab.

import { pool } from '../command-storage/database/database.ts';

interface Stream {
    at: number; // Unix seconds
    title: string;
}

const SHOWN = 3;
// Keep listing a stream for a while after its start time, in case someone asks as it begins.
const STARTED_GRACE_SECONDS = 60 * 60;

// Chat can't convert times per viewer the way Discord does, so say which time zone this is.
function formatTime(at: number): string {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: process.env.SCHEDULE_TIMEZONE?.trim() || undefined,
        weekday: 'short', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(at * 1000));
}

export function formatSchedule(streams: Stream[], now = Date.now() / 1000): string | undefined {
    const upcoming = streams
        .filter(stream => stream.at > now - STARTED_GRACE_SECONDS)
        .sort((a, b) => a.at - b.at)
        .slice(0, SHOWN);
    if (!upcoming.length) return undefined;
    const list = upcoming.map(s => `${formatTime(s.at)}${s.title ? ` - ${s.title}` : ''}`).join(' | ');
    return `Upcoming streams: ${list}`;
}

export async function scheduleReply(): Promise<string | undefined> {
    try {
        const result = await pool.query<{ data: { streams: Stream[] } }>(
            'SELECT data FROM discord_schedules ORDER BY week DESC LIMIT 8',
        );
        return formatSchedule(result.rows.flatMap(row => row.data.streams));
    } catch (error: unknown) {
        // The table doesn't exist until the first schedule is saved.
        if ((error as { code?: string }).code !== '42P01') console.error('[SCHEDULE] Could not read the schedule:', error);
        return undefined;
    }
}
