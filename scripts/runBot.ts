import 'dotenv/config';

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { sendAlert } from '../src/alerts.ts';

// Starts the Twitch bot, plus the YouTube bot and Discord notifier when configured,
// as separate processes. If one crashes, only that one restarts.
//
//   pnpm start                Twitch, + YouTube if YOUTUBE_CLIENT_ID and YOUTUBE_CHANNEL_ID are set,
//                             + Discord if DISCORD_WEBHOOK_URL is set
//   pnpm start --no-youtube   skip YouTube
//   pnpm start --no-discord   skip Discord

interface Bot {
    name: string;
    script: string;
    child?: ChildProcess;
    restarts: number;
    startedAt: number;
    timer?: NodeJS.Timeout;
    alerted?: boolean; // A crash was reported and it hasn't recovered yet.
    recovery?: NodeJS.Timeout;
}

const MIN_RESTART_MS = 5_000;
const MAX_RESTART_MS = 5 * 60_000;
// A bot that stays up this long is considered healthy again, which resets its backoff.
const HEALTHY_MS = 2 * 60_000;
// Stopping the service can end the bots just before the launcher hears about it, so wait before reporting.
const ALERT_DELAY_MS = 3_000;
const HEARTBEAT_MS = 60_000;
// A bot has to stay up this long before it counts toward the heartbeat.
const SETTLED_MS = 30_000;

const youtubeConfigured = Boolean(process.env.YOUTUBE_CLIENT_ID?.trim() && process.env.YOUTUBE_CHANNEL_ID?.trim());
const youtubeWanted = !process.argv.includes('--no-youtube');

const bots: Bot[] = [{ name: 'twitch', script: 'src/server.ts', restarts: 0, startedAt: 0 }];
if (youtubeWanted && youtubeConfigured) {
    bots.push({ name: 'youtube', script: 'src/youtube.ts', restarts: 0, startedAt: 0 });
} else if (youtubeWanted) {
    console.log('[launcher] YouTube is not configured (YOUTUBE_CLIENT_ID / YOUTUBE_CHANNEL_ID). Skipping YouTube.');
}
if (!process.argv.includes('--no-discord') && process.env.DISCORD_WEBHOOK_URL?.trim()) {
    bots.push({ name: 'discord', script: 'src/discord.ts', restarts: 0, startedAt: 0 });
}

let stopping = false;

function pipe(stream: NodeJS.ReadableStream | null, label: string, write: (line: string) => void): void {
    if (!stream) return;
    createInterface({ input: stream }).on('line', line => write(`[${label}] ${line}`));
}

function start(bot: Bot): void {
    bot.startedAt = Date.now();
    // Same as `tsx <script>`, without needing a shell.
    const child = spawn(process.execPath, ['--import', 'tsx', bot.script], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
    });
    bot.child = child;

    pipe(child.stdout, bot.name, line => console.log(line));
    pipe(child.stderr, bot.name, line => console.error(line));

    if (bot.alerted) {
        bot.recovery = setTimeout(() => {
            bot.alerted = false;
            void sendAlert(`The ${bot.name} bot is back and has stayed up for ${HEALTHY_MS / 60_000} minutes.`);
        }, HEALTHY_MS);
    }

    child.on('exit', (code, signal) => {
        bot.child = undefined;
        clearTimeout(bot.recovery);
        if (stopping) return;

        // One message per outage, not one per restart attempt.
        if (!bot.alerted) {
            bot.alerted = true;
            setTimeout(() => {
                if (stopping) return;
                void sendAlert(
                    `The ${bot.name} bot stopped (${signal ?? `exit code ${code}`}) and is being restarted. ` +
                    'Check the logs if you do not get a recovery message.',
                );
            }, ALERT_DELAY_MS);
        }

        if (Date.now() - bot.startedAt >= HEALTHY_MS) bot.restarts = 0;
        const delay = Math.min(MAX_RESTART_MS, MIN_RESTART_MS * 2 ** bot.restarts);
        bot.restarts++;
        console.error(
            `[launcher] ${bot.name} stopped (${signal ?? `exit code ${code}`}). ` +
            `Restarting in ${Math.round(delay / 1000)}s. The other bot keeps running.`,
        );
        bot.timer = setTimeout(() => start(bot), delay);
    });
}

function stopAll(signal: NodeJS.Signals): void {
    if (stopping) return;
    stopping = true;
    console.log(`[launcher] Stopping (${signal})...`);

    for (const bot of bots) {
        clearTimeout(bot.timer);
        clearTimeout(bot.recovery);
        bot.child?.kill('SIGTERM');
    }

    // Give the bots a moment to close cleanly, then make sure nothing is left behind.
    const deadline = setTimeout(() => {
        for (const bot of bots) bot.child?.kill('SIGKILL');
        process.exit(0);
    }, 5_000);
    deadline.unref();

    const check = setInterval(() => {
        if (bots.every(bot => !bot.child)) {
            clearInterval(check);
            process.exit(0);
        }
    }, 100);
}

// Optional outside check for when this whole computer goes offline and can't report it.
// The address is pinged while every bot is healthy; the service alerts you when pings stop.
function startHeartbeat(url: string): void {
    let failing = false;
    setInterval(() => {
        const healthy = !stopping && bots.every(bot => bot.child && !bot.alerted && Date.now() - bot.startedAt >= SETTLED_MS);
        if (!healthy) return;
        fetch(url, { signal: AbortSignal.timeout(10_000) })
            .then(response => {
                if (!response.ok) throw new Error(`status ${response.status}`);
                failing = false;
            })
            .catch((error: unknown) => {
                // Log the first failure only, and never the address, which is private.
                if (!failing) console.error('[launcher] Heartbeat ping failed:', error instanceof Error ? error.message : error);
                failing = true;
            });
    }, HEARTBEAT_MS);
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

console.log(`[launcher] Starting: ${bots.map(bot => bot.name).join(' + ')}`);
for (const bot of bots) start(bot);

const heartbeatUrl = process.env.HEALTHCHECK_URL?.trim();
if (heartbeatUrl) startHeartbeat(heartbeatUrl);
