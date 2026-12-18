import { pool } from '../../command-storage/database/database.ts';
import { checkTwitchLive } from './twitchLive.ts';
import { countWordActions, type WordActionCounts } from '../../command-storage/database/modActionStore.ts';

export interface DashboardSummary {
    generatedAt: string;
    stream: {
        status: 'live' | 'offline' | 'unknown';
        startedAt: string | null;
        endedAt: string | null;
        // 'twitch' when Twitch confirmed it, 'database' when Twitch couldn't be reached.
        source: 'twitch' | 'database';
    };
    commandUses: {
        total: number;
        top: { name: string; uses: number; twitch: number; youtube: number  }[];
        // Every command used, most used first. `top` is the first five.
        all: { name: string; uses: number; twitch: number; youtube: number }[];
        twitch: number;
        youtube: number;
    };
    links: {
        removed: number;
        failed: number;
        pending: number;
    };
    // Chat word rule actions in the same stream. Link removals are in `links`.
    wordActions: WordActionCounts;
    regulars: {
        active: number;
        addedThisWeek: number;
    };
    commands: {
        total: number;
        enabled: number;
        aliases: number;
        list: { name: string; enabled: boolean; response: string; aliases: string[] }[];
    };
    youtube: {
        connected: boolean;
        botChannel: string | null;
        // 'off' = not signed in, 'stopped' = the YouTube process isn't reporting.
        status: 'live' | 'offline' | 'paused' | 'stopped' | 'off';
        videoId: string | null;
        startedAt: string | null;
        quotaUsed: number | null;
        quotaBudget: number | null;
    };
    // Sections that couldn't load. The rest of the dashboard still works.
    warnings: string[];
}

interface SessionRow {
    id: string;
    broadcaster_id: string;
    twitch_stream_id: string;
    started_at: Date;
    offline_since: Date | null;
    ended_at: Date | null;
    link_reset_generation: number;
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
    // The Twitch bot updates this table every 30 seconds, so the newest row is the current or last stream.
    const sessionResult = await pool.query<SessionRow>(`
        SELECT id::TEXT AS id, broadcaster_id, twitch_stream_id, started_at,
            offline_since, ended_at, link_reset_generation
        FROM twitch_moderation_sessions
        ORDER BY started_at DESC
        LIMIT 1
    `);
    const session = sessionResult.rows[0];

    const warnings: string[] = [];
    // One broken table shouldn't take down the whole dashboard.
    async function section<T>(label: string, load: () => Promise<T>, fallback: T): Promise<T> {
        try {
            return await load();
        } catch (error: unknown) {
            console.error(`[DASHBOARD] Could not load ${label}:`, error instanceof Error ? error.message : error);
            warnings.push(`${label} unavailable`);
            return fallback;
        }
    }

    const noWordActions: WordActionCounts = { deleted: 0, timeouts: 0, bans: 0, failed: 0 };
    const [twitchUses, links, regulars, commands, youtube, wordActions] = await Promise.all([
        session ? section('Command stats', () => getTwitchCommandUses(session), new Map() as UseCounts) : new Map() as UseCounts,
        session ? section('Link stats', () => getLinkCounts(session), { removed: 0, failed: 0, pending: 0 }) : { removed: 0, failed: 0, pending: 0 },
        session ? section('Regulars', () => getRegulars(session.broadcaster_id), { active: 0, addedThisWeek: 0 }) : { active: 0, addedThisWeek: 0 },
        getCommands(),
        section('YouTube status', getYouTube, { connected: false, botChannel: null, status: 'off' as const, videoId: null, startedAt: null, quotaUsed: null, quotaBudget: null }),
        session
            ? section('Mod action stats', () => countWordActions(
                session.broadcaster_id,
                session.started_at,
                // A little grace after the stream ends, for actions that finish as it closes.
                (session.ended_at ?? session.offline_since)
                    ? new Date((session.ended_at ?? session.offline_since)!.getTime() + 60_000)
                    : null,
            ), noWordActions)
            : noWordActions,
    ]);

    const youtubeUses = await section(
        'YouTube command stats',
        () => getYouTubeCommandUses(youtube.status === 'live' ? youtube.videoId : null),
        new Map() as UseCounts,
    );

    const sessionOpen = Boolean(session && !session.ended_at && !session.offline_since);
    const twitch = session ? await checkTwitchLive(session.broadcaster_id) : undefined;
    // Trust Twitch when it answers; the database can be stale if the bot was stopped mid-stream.
    const live = twitch ? twitch.live : sessionOpen;

    // Live on a stream the bot never recorded (it wasn't running): the saved stats belong to an older stream.
    const untrackedStream = Boolean(twitch?.live && twitch.streamId && session && twitch.streamId !== session.twitch_stream_id);
    if (untrackedStream) {
        warnings.push('Bot is not tracking this stream. Start the Twitch bot');
    }

    let endedAt: string | null = null;
    if (session && !live) {
        const recordedEnd = session.ended_at ?? session.offline_since;
        // An open session that Twitch says is over: the bot missed the end, so the end time is unknown.
        endedAt = recordedEnd?.toISOString() ?? null;
    }

    return {
        generatedAt: new Date().toISOString(),
        stream: {
            status: session ? (live ? 'live' : 'offline') : 'unknown',
            startedAt: live && twitch?.startedAt ? twitch.startedAt : session?.started_at.toISOString() ?? null,
            endedAt,
            source: twitch ? 'twitch' : 'database',
        },
        commandUses: combineUses(untrackedStream ? new Map() : twitchUses, youtubeUses),
        links: untrackedStream ? { removed: 0, failed: 0, pending: 0 } : links,
        wordActions: untrackedStream ? noWordActions : wordActions,
        regulars,
        commands,
        youtube,
        warnings,
    };
}

type UseCounts = Map<string, number>;

async function getTwitchCommandUses(session: SessionRow): Promise<UseCounts> {
    const result = await pool.query<{ command_name: string; uses: string }>(`
        SELECT command_name, COUNT(*)::TEXT AS uses
        FROM twitch_stream_command_uses
        WHERE broadcaster_id = $1 AND twitch_stream_id = $2
        GROUP BY command_name
    `, [session.broadcaster_id, session.twitch_stream_id]);
    return new Map(result.rows.map(row => [row.command_name, Number(row.uses)]));
}

// Uses from the current YouTube stream, or the most recent one if it's offline.
async function getYouTubeCommandUses(liveVideoId: string | null): Promise<UseCounts> {
    const exists = await pool.query<{ found: boolean }>(
        `SELECT to_regclass('youtube_stream_command_uses') IS NOT NULL AS found`,
    );
    if (!exists.rows[0]?.found) return new Map();

    const channelId = process.env.YOUTUBE_CHANNEL_ID?.trim() || null;
    const result = await pool.query<{ command_name: string; uses: string }>(`
        WITH target AS (
            SELECT COALESCE($1::TEXT, (
                SELECT video_id FROM youtube_stream_command_uses
                WHERE $2::TEXT IS NULL OR channel_id = $2
                ORDER BY used_at DESC LIMIT 1
            )) AS video_id
        )
        SELECT command_name, COUNT(*)::TEXT AS uses
        FROM youtube_stream_command_uses, target
        WHERE youtube_stream_command_uses.video_id = target.video_id
          AND ($2::TEXT IS NULL OR channel_id = $2)
        GROUP BY command_name
    `, [liveVideoId, channelId]);
    return new Map(result.rows.map(row => [row.command_name, Number(row.uses)]));
}

function combineUses(twitch: UseCounts, youtube: UseCounts): DashboardSummary['commandUses'] {
    const all = new Map(twitch);
    for (const [name, uses] of youtube) all.set(name, (all.get(name) ?? 0) + uses);
    const sum = (counts: UseCounts) => [...counts.values()].reduce((total, uses) => total + uses, 0);

    const ranked = [...all]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, uses]) => ({ name, uses, twitch: twitch.get(name) ?? 0, youtube: youtube.get(name) ?? 0 }));

    return {
        total: sum(all),
        top: ranked.slice(0, 5),
        all: ranked,
        twitch: sum(twitch),
        youtube: sum(youtube),
    };
}

async function getLinkCounts(session: SessionRow): Promise<DashboardSummary['links']> {
    // Only strikes from the current reset generation count, matching the bot's own logic.
    const result = await pool.query<{ deletion_status: string; count: string }>(`
        SELECT deletion_status, COUNT(*)::TEXT AS count
        FROM twitch_link_infractions
        WHERE session_id = $1 AND reset_generation = $2
        GROUP BY deletion_status
    `, [session.id, session.link_reset_generation]);

    const count = (status: string) => Number(result.rows.find(row => row.deletion_status === status)?.count ?? 0);
    return { removed: count('succeeded'), failed: count('failed'), pending: count('pending') };
}

async function getRegulars(broadcasterId: string): Promise<DashboardSummary['regulars']> {
    const result = await pool.query<{ active: string; added: string }>(`
        SELECT
            COUNT(*) FILTER (WHERE granted_at IS NOT NULL AND revoked_at IS NULL)::TEXT AS active,
            COUNT(*) FILTER (
                WHERE granted_at IS NOT NULL AND revoked_at IS NULL
                  AND granted_at > NOW() - INTERVAL '7 days'
            )::TEXT AS added
        FROM twitch_regulars
        WHERE broadcaster_id = $1
    `, [broadcasterId]);

    return {
        active: Number(result.rows[0]?.active ?? 0),
        addedThisWeek: Number(result.rows[0]?.added ?? 0),
    };
}

async function getCommands(): Promise<DashboardSummary['commands']> {
    const result = await pool.query<{ name: string; enabled: boolean; response: string; aliases: string[] }>(`
        SELECT c.name, c.enabled, c.response,
            COALESCE(ARRAY_AGG(a.alias ORDER BY a.alias) FILTER (WHERE a.alias IS NOT NULL), '{}') AS aliases
        FROM commands AS c
        LEFT JOIN command_aliases AS a ON a.command_name = c.name
        GROUP BY c.name
        ORDER BY c.name
    `);

    return {
        total: result.rows.length,
        enabled: result.rows.filter(row => row.enabled).length,
        aliases: result.rows.reduce((sum, row) => sum + row.aliases.length, 0),
        list: result.rows,
    };
}

async function getYouTube(): Promise<DashboardSummary['youtube']> {
    // Both YouTube tables are optional, so check they exist first.
    const tables = await pool.query<{ tokens: boolean; status: boolean }>(`
        SELECT to_regclass('youtube_auth_tokens') IS NOT NULL AS tokens,
               to_regclass('youtube_status') IS NOT NULL AS status
    `);
    const off: DashboardSummary['youtube'] = {
        connected: false, botChannel: null, status: 'off',
        videoId: null, startedAt: null, quotaUsed: null, quotaBudget: null,
    };
    if (!tables.rows[0]?.tokens) return off;

    const token = await pool.query<{ bot_channel_title: string }>(
        'SELECT bot_channel_title FROM youtube_auth_tokens ORDER BY updated_at DESC LIMIT 1',
    );
    const botChannel = token.rows[0]?.bot_channel_title ?? null;
    if (botChannel === null) return off;

    const base = { ...off, connected: true, botChannel, status: 'stopped' as const };
    if (!tables.rows[0]?.status) return base;

    const channelId = process.env.YOUTUBE_CHANNEL_ID?.trim();
    const result = await pool.query<{
        state: 'live' | 'offline' | 'paused';
        video_id: string | null;
        started_at: Date | null;
        quota_used: number;
        quota_budget: number;
        stale: boolean;
    }>(`
        SELECT state, video_id, started_at, quota_used, quota_budget,
            -- Missed two updates in a row (plus a minute of slack): the process has stopped.
            updated_at < NOW() - make_interval(secs => next_update_seconds * 2 + 60) AS stale
        FROM youtube_status
        ${channelId ? 'WHERE channel_id = $1' : ''}
        ORDER BY updated_at DESC
        LIMIT 1
    `, channelId ? [channelId] : []);

    const row = result.rows[0];
    if (!row) return base;

    return {
        connected: true,
        botChannel,
        status: row.stale ? 'stopped' : row.state,
        videoId: row.stale ? null : row.video_id,
        startedAt: row.stale ? null : row.started_at?.toISOString() ?? null,
        quotaUsed: row.quota_used,
        quotaBudget: row.quota_budget,
    };
}
