import 'dotenv/config';

import { pool } from '../command-storage/database/database.ts';
import { getBroadcaster, getLiveStream } from './twitchApp.ts';
import { buildAnnouncement, type LiveInfo } from './discord/announcement.ts';
import { editMessage, postMessage, webhookUrl } from './discord/webhook.ts';

// Posts one Discord message when the channel goes live on Twitch or YouTube,
// edits it to add the second platform if that starts later, and marks it ended afterward.
// YouTube status comes from the YouTube bot via the database, so this uses no YouTube quota.

function seconds(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive whole number.`);
    return value;
}

webhookUrl(); // Fail fast with a clear message if the URL is missing or wrong.
const checkMs = seconds('DISCORD_CHECK_SECONDS', 60) * 1000;
// After one platform goes live, wait this long for the other before posting (multistream).
const waitMs = seconds('DISCORD_WAIT_SECONDS', 90) * 1000;
// Treat a short drop as the same stream, so a reconnect doesn't post again.
const endGraceMs = seconds('DISCORD_END_GRACE_SECONDS', 600) * 1000;
const youtubeChannelId = process.env.YOUTUBE_CHANNEL_ID?.trim() || null;

await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_live_announcements (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        message_id TEXT NOT NULL,
        twitch_stream_id TEXT,
        youtube_video_id TEXT,
        title TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_live_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMPTZ
    )
`);

interface Announcement {
    id: string;
    message_id: string;
    twitch_stream_id: string | null;
    youtube_video_id: string | null;
    title: string | null;
    last_live_at: Date;
}

async function openAnnouncement(): Promise<Announcement | undefined> {
    const result = await pool.query<Announcement>(`
        SELECT id::TEXT AS id, message_id, twitch_stream_id, youtube_video_id, title, last_live_at
        FROM discord_live_announcements
        WHERE ended_at IS NULL
        ORDER BY started_at DESC
        LIMIT 1
    `);
    return result.rows[0];
}

// Has this exact stream been announced before? Stops a re-post after a restart.
async function alreadyAnnounced(twitchStreamId: string | null, youtubeVideoId: string | null): Promise<boolean> {
    const result = await pool.query(`
        SELECT 1 FROM discord_live_announcements
        WHERE ($1::TEXT IS NOT NULL AND twitch_stream_id = $1)
           OR ($2::TEXT IS NOT NULL AND youtube_video_id = $2)
        LIMIT 1
    `, [twitchStreamId, youtubeVideoId]);
    return (result.rowCount ?? 0) > 0;
}

async function youtubeLiveVideo(): Promise<string | null> {
    const exists = await pool.query<{ found: boolean }>(`SELECT to_regclass('youtube_status') IS NOT NULL AS found`);
    if (!exists.rows[0]?.found) return null;
    const result = await pool.query<{ video_id: string | null }>(`
        SELECT video_id FROM youtube_status
        WHERE state = 'live'
          AND ($1::TEXT IS NULL OR channel_id = $1)
          AND updated_at >= NOW() - make_interval(secs => next_update_seconds * 2 + 60)
        ORDER BY updated_at DESC
        LIMIT 1
    `, [youtubeChannelId]);
    return result.rows[0]?.video_id ?? null;
}

let firstSeenLiveAt: number | null = null;
// Redraw an open post once after a restart, so changes to its look show up mid-stream.
let refreshed = false;

async function check(): Promise<void> {
    const broadcaster = await getBroadcaster();
    const twitch = await getLiveStream(broadcaster.id).catch((error: unknown) => {
        console.error('[DISCORD] Could not check Twitch:', error instanceof Error ? error.message : error);
        return undefined; // Unknown this round; don't treat as offline.
    });
    const youtubeVideoId = await youtubeLiveVideo();
    const open = await openAnnouncement();

    if (twitch === undefined && !youtubeVideoId) return;
    const live = Boolean(twitch) || Boolean(youtubeVideoId);

    const info = (ended: boolean, title: string | null): LiveInfo => ({
        channelName: broadcaster.displayName,
        title,
        gameName: twitch?.gameName || null,
        twitchUrl: twitch || (ended && open?.twitch_stream_id) ? `https://twitch.tv/${broadcaster.login}` : null,
        youtubeUrl: youtubeVideoId ? `https://youtu.be/${youtubeVideoId}` : null,
        ended,
    });

    if (!live) {
        firstSeenLiveAt = null;
        if (open && Date.now() - open.last_live_at.getTime() >= endGraceMs) {
            await editMessage(open.message_id, await buildAnnouncement(info(true, open.title)));
            await pool.query('UPDATE discord_live_announcements SET ended_at = NOW() WHERE id = $1', [open.id]);
            console.log('[DISCORD] Stream ended. Updated the announcement.');
        }
        return;
    }

    const twitchId = twitch?.id ?? null;
    const title = twitch?.title || open?.title || null;

    if (open) {
        // Still live: add any platform that started after the post.
        const addedTwitch = twitchId && twitchId !== open.twitch_stream_id;
        const addedYouTube = youtubeVideoId && youtubeVideoId !== open.youtube_video_id;
        // Not while Twitch is unknown, which would drop its link from the post.
        const refresh = !refreshed && twitch !== undefined;
        if (addedTwitch || addedYouTube || refresh) {
            const current = info(false, title);
            // Keep a YouTube link that's already posted, even if its status hasn't caught up since the restart.
            if (!current.youtubeUrl && open.youtube_video_id) current.youtubeUrl = `https://youtu.be/${open.youtube_video_id}`;
            await editMessage(open.message_id, await buildAnnouncement(current));
            if (refresh) refreshed = true;
            console.log(addedTwitch || addedYouTube
                ? `[DISCORD] Added ${addedTwitch ? 'Twitch' : 'YouTube'} link to the announcement.`
                : '[DISCORD] Refreshed the open announcement.');
        }
        await pool.query(`
            UPDATE discord_live_announcements
            SET last_live_at = NOW(),
                twitch_stream_id = COALESCE($2, twitch_stream_id),
                youtube_video_id = COALESCE($3, youtube_video_id),
                title = COALESCE($4, title)
            WHERE id = $1
        `, [open.id, twitchId, youtubeVideoId, title]);
        return;
    }

    if (await alreadyAnnounced(twitchId, youtubeVideoId)) return;

    // Just went live. Give the other platform a moment so one post can include both links.
    firstSeenLiveAt ??= Date.now();
    const bothLive = Boolean(twitch) && Boolean(youtubeVideoId);
    if (!bothLive && Date.now() - firstSeenLiveAt < waitMs) return;

    const message = await postMessage(await buildAnnouncement(info(false, title)));
    await pool.query(`
        INSERT INTO discord_live_announcements (message_id, twitch_stream_id, youtube_video_id, title)
        VALUES ($1, $2, $3, $4)
    `, [message.id, twitchId, youtubeVideoId, title]);
    firstSeenLiveAt = null;
    refreshed = true;
    console.log(`[DISCORD] Posted go-live announcement (${[twitch ? 'Twitch' : null, youtubeVideoId ? 'YouTube' : null].filter(Boolean).join(' + ')}).`);
}

console.log(`[DISCORD] Watching for go-live every ${checkMs / 1000}s.`);
for (;;) {
    try {
        await check();
    } catch (error: unknown) {
        console.error('[DISCORD] Check failed:', error instanceof Error ? error.message : error);
    }
    await new Promise(resolve => setTimeout(resolve, checkMs));
}
