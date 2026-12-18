import 'dotenv/config';

import { handleCommand } from './commandHandler.ts';
import { loadYouTubeToken } from '../command-storage/database/youtubeTokenStore.ts';
import { saveYouTubeStatus, type YouTubeState } from '../command-storage/database/youtubeStatusStore.ts';
import { recordYouTubeCommandUse } from '../command-storage/database/youtubeCommandUsage.ts';
import type { SavedCommandUse } from './commandUsage.ts';
import { YouTubeApi, YouTubeApiError, type LiveChatMessage } from './youtube/youtubeApi.ts';

function requireEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing environment variable: ${name}`);
    return value;
}

function seconds(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive whole number.`);
    return value;
}

const clientId = requireEnv('YOUTUBE_CLIENT_ID');
const clientSecret = requireEnv('YOUTUBE_CLIENT_SECRET');
const channelId = requireEnv('YOUTUBE_CHANNEL_ID');
if (!/^UC[\w-]{22}$/.test(channelId)) {
    throw new Error('YOUTUBE_CHANNEL_ID must be the streamer\'s channel ID (starts with UC, 24 characters).');
}
// Optional: skip live detection and use this video's chat directly.
const fixedVideoId = process.env.YOUTUBE_VIDEO_ID?.trim() || undefined;

const minPollMs = seconds('YOUTUBE_MIN_POLL_SECONDS', 10) * 1000;
const offlineCheckMs = seconds('YOUTUBE_OFFLINE_CHECK_SECONDS', 300) * 1000;
const dailyBudget = seconds('YOUTUBE_DAILY_QUOTA', 9000);

const saved = await loadYouTubeToken(clientId);
if (!saved) throw new Error('No saved YouTube credentials. Run pnpm youtube:authorize first.');

const botChannelId = saved.botChannelId;
const api = new YouTubeApi(clientId, clientSecret, saved.refreshToken, dailyBudget);
console.log(`[YT] Bot channel: ${saved.botChannelTitle}`);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const HEARTBEAT_MS = 60_000;
let current: { videoId: string | null; startedAt: Date | null } = { videoId: null, startedAt: null };
let lastReportAt = 0;

// Saves status for the dashboard. A failed save is logged but never stops the bot.
async function report(state: YouTubeState, nextUpdateMs: number): Promise<void> {
    lastReportAt = Date.now();
    try {
        await saveYouTubeStatus({
            channelId,
            state,
            videoId: state === 'offline' ? null : current.videoId,
            startedAt: state === 'offline' ? null : current.startedAt,
            quotaUsed: api.quota.usedToday,
            quotaBudget: dailyBudget,
            nextUpdateSeconds: nextUpdateMs / 1000,
        });
    } catch (error: unknown) {
        console.error('[YT] Could not save status for the dashboard:', error instanceof Error ? error.message : error);
    }
}

function msUntilPacificMidnight(): number {
    const now = new Date();
    const pacific = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
    const midnight = new Date(pacific);
    midnight.setHours(24, 0, 30, 0);
    return midnight.getTime() - pacific.getTime();
}

async function waitForLiveChat(): Promise<string> {
    for (;;) {
        try {
            const live = fixedVideoId
                ? await api.getLiveChatIdForVideos([fixedVideoId])
                : await api.findLiveChatId(channelId);
            if (live) {
                console.log(`[YT] Live: https://youtu.be/${live.videoId}`);
                current = { videoId: live.videoId, startedAt: new Date() };
                await report('live', HEARTBEAT_MS);
                return live.liveChatId;
            }
            await report('offline', offlineCheckMs);
        } catch (error) {
            await handleError(error);
        }
        await sleep(offlineCheckMs);
    }
}

async function handleError(error: unknown): Promise<void> {
    if (error instanceof YouTubeApiError && ['quotaExceeded', 'localBudgetReached'].includes(error.reason)) {
        const wait = msUntilPacificMidnight();
        console.warn(`[YT] Out of quota (${api.quota.usedToday} units used). Pausing ${Math.round(wait / 60000)} minutes until the daily reset.`);
        await report('paused', wait);
        await sleep(wait);
        return;
    }
    console.error('[YT]', error instanceof Error ? error.message : error);
}

async function handleMessage(liveChatId: string, item: LiveChatMessage): Promise<void> {
    if (item.snippet.type !== 'textMessageEvent') return;
    if (item.authorDetails.channelId === botChannelId) return;

    const text = item.snippet.textMessageDetails?.messageText ?? item.snippet.displayMessage ?? '';
    const name = item.authorDetails.displayName;
    console.log(`[YT] ${name}: ${text}`);
    if (!text.trimStart().startsWith('!')) return;

    const usage: { saved?: SavedCommandUse } = {};
    const reply = await handleCommand(text, name, {
        canManageCommands: item.authorDetails.isChatOwner || item.authorDetails.isChatModerator,
        platform: 'youtube',
        channel: channelId,
        onSavedReply: (use) => { usage.saved = use; },
    });
    if (reply === undefined) return;

    try {
        await api.sendMessage(liveChatId, reply);
    } catch (error) {
        await handleError(error);
        return;
    }

    // Count saved-command replies for the dashboard, like the Twitch bot does.
    if (usage.saved && current.videoId) {
        try {
            await recordYouTubeCommandUse(channelId, current.videoId, item.id, usage.saved);
        } catch (error: unknown) {
            console.error('[YT] Could not record command use:', error instanceof Error ? error.message : error);
        }
    }
}

async function runChat(liveChatId: string): Promise<void> {
    let pageToken: string | undefined;
    let firstPage = true;

    for (;;) {
        let page;
        try {
            page = await api.listMessages(liveChatId, pageToken);
        } catch (error) {
            if (error instanceof YouTubeApiError &&
                ['liveChatEnded', 'liveChatNotFound', 'liveChatDisabled', 'forbidden'].includes(error.reason)) {
                console.log(`[YT] Chat closed (${error.reason}).`);
                return;
            }
            await handleError(error);
            await sleep(minPollMs);
            continue;
        }

        // The first page is old history from before the bot joined. Don't answer it.
        if (!firstPage) {
            for (const item of page.items) {
                await handleMessage(liveChatId, item).catch((error: unknown) => {
                    console.error('[YT] Could not process message:', error);
                });
            }
        }
        firstPage = false;
        pageToken = page.nextPageToken;

        // Keep the dashboard's live status and quota count fresh while connected.
        if (!page.offlineAt && Date.now() - lastReportAt >= HEARTBEAT_MS) {
            await report('live', HEARTBEAT_MS);
        }

        if (page.offlineAt) {
            console.log('[YT] Stream went offline.');
            return;
        }

        await sleep(Math.max(page.pollingIntervalMillis, minPollMs));
    }
}

for (;;) {
    console.log('[YT] Waiting for the stream to go live...');
    const liveChatId = await waitForLiveChat();
    console.log('[YT] Connected to YouTube chat');
    await runChat(liveChatId);
    console.log(`[YT] Quota used today: ${api.quota.usedToday}/${dailyBudget}`);
    current = { videoId: null, startedAt: null };
    await report('offline', 60_000);
    await sleep(60_000);
}
