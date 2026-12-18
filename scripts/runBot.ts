import 'dotenv/config';

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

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
}

const MIN_RESTART_MS = 5_000;
const MAX_RESTART_MS = 5 * 60_000;
// A bot that stays up this long is considered healthy again, which resets its backoff.
const HEALTHY_MS = 2 * 60_000;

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

    child.on('exit', (code, signal) => {
        bot.child = undefined;
        if (stopping) return;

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

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

console.log(`[launcher] Starting: ${bots.map(bot => bot.name).join(' + ')}`);
for (const bot of bots) start(bot);
