import 'dotenv/config';

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';

import { getDashboardSummary } from './dashboard/summary.ts';
import { runDashboardAction } from './dashboard/actions.ts';
import { streamLogs } from './dashboard/logs.ts';
import { listRegulars, runRegularAction } from './dashboard/regulars.ts';
import { listBookmarkGroups, runBookmarkAction } from './dashboard/bookmarks.ts';
import { getModActionList } from './dashboard/modActions.ts';
import { getDiscordStatus, postAnnouncement } from './dashboard/discord.ts';
import { getSchedule, saveSchedule } from './dashboard/schedule.ts';
import { loadSettings, resetSettings, saveSettings } from './botSettings.ts';
import { describeAccess, identify, isAllowedNetwork, isSameOriginWrite, login, logout, roleOf } from './dashboard/auth.ts';

// Defaults to this machine only. Set DASHBOARD_HOST=0.0.0.0 to also allow Tailscale devices.
const host = process.env.DASHBOARD_HOST?.trim() || '127.0.0.1';
const port = Number(process.env.DASHBOARD_PORT?.trim() || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DASHBOARD_PORT must be a port number between 1 and 65535.');
}

// Only these files are served. Nothing else on disk is reachable.
const staticFiles: Record<string, { file: string; type: string }> = {
    '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
    '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
    '/regulars.js': { file: 'regulars.js', type: 'text/javascript; charset=utf-8' },
    '/regulars.css': { file: 'regulars.css', type: 'text/css; charset=utf-8' },
    '/logs.js': { file: 'logs.js', type: 'text/javascript; charset=utf-8' },
    '/logs.css': { file: 'logs.css', type: 'text/css; charset=utf-8' },
    '/commandstats.js': { file: 'commandstats.js', type: 'text/javascript; charset=utf-8' },
    '/commandstats.css': { file: 'commandstats.css', type: 'text/css; charset=utf-8' },
    '/logo.png': { file: 'logo.png', type: 'image/png' },
    '/bookmarks.js': { file: 'bookmarks.js', type: 'text/javascript; charset=utf-8' },
    '/bookmarks.css': { file: 'bookmarks.css', type: 'text/css; charset=utf-8' },
    '/modactions.js': { file: 'modactions.js', type: 'text/javascript; charset=utf-8' },
    '/modactions.css': { file: 'modactions.css', type: 'text/css; charset=utf-8' },
    '/discord.js': { file: 'discord.js', type: 'text/javascript; charset=utf-8' },
    '/discord.css': { file: 'discord.css', type: 'text/css; charset=utf-8' },
    '/schedule.js': { file: 'schedule.js', type: 'text/javascript; charset=utf-8' },
    '/schedule.css': { file: 'schedule.css', type: 'text/css; charset=utf-8' },
    '/settings.js': { file: 'settings.js', type: 'text/javascript; charset=utf-8' },
    '/settings.css': { file: 'settings.css', type: 'text/css; charset=utf-8' },
};
// Name shown in the browser tab and on the sign-in page. Set DASHBOARD_TITLE in .env to change it.
const dashboardTitle = (process.env.DASHBOARD_TITLE?.trim() || 'Chat Bot').slice(0, 60);
const escapeHtml = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const publicDir = new URL('../dashboard/', import.meta.url);
const bootId = String(Date.now());
const MAX_BODY_BYTES = 8 * 1024;

const securityHeaders = {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
};

function send(
    res: ServerResponse,
    status: number,
    type: string,
    body: string | Buffer,
    extraHeaders: Record<string, string> = {},
): void {
    res.writeHead(status, {
        ...securityHeaders,
        'Content-Type': type,
        'Cache-Control': 'no-store',
        ...extraHeaders,
    });
    res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown, extraHeaders: Record<string, string> = {}): void {
    send(res, status, 'application/json; charset=utf-8', JSON.stringify(data), extraHeaders);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) throw new Error('Request too large.');
        chunks.push(chunk as Buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedNetwork(req)) {
        send(res, 403, 'text/plain; charset=utf-8', 'This dashboard is only available on its private network.');
        return;
    }

    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const identity = await identify(req);
    const user = identity?.user;
    const role = user ? roleOf(user) : null;

    if (req.method === 'GET' || req.method === 'HEAD') {
        const entry = staticFiles[path];
        if (entry) {
            let body: Buffer | string = await readFile(new URL(entry.file, publicDir));
            if (path === '/') body = body.toString('utf8').replaceAll('{{DASHBOARD_TITLE}}', escapeHtml(dashboardTitle));
            send(res, 200, entry.type, body, { 'Cache-Control': 'no-cache' });
            return;
        }

        if (path === '/api/me') {
            sendJson(res, user ? 200 : 401, { user: user ?? null, via: identity?.via ?? null, role });
            return;
        }

        if (path === '/api/summary') {
            if (!user) return sendJson(res, 401, { error: 'Sign in first.' });
            try {
                sendJson(res, 200, { ...(await getDashboardSummary()), user, via: identity?.via, role, bootId });
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load summary:', error);
                sendJson(res, 503, { error: 'Database unavailable.' });
            }
            return;
        }

        if (path === '/api/regulars') {
            if (!user) return sendJson(res, 401, { error: 'Sign in first.' });
            try {
                sendJson(res, 200, await listRegulars());
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load regulars:', error);
                sendJson(res, 503, { error: error instanceof Error ? error.message : 'Could not load regulars.' });
            }
            return;
        }

        if (path === '/api/bookmarks') {
            if (!user) return sendJson(res, 401, { error: 'Sign in first.' });
            try {
                sendJson(res, 200, await listBookmarkGroups());
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load bookmarks:', error);
                sendJson(res, 503, { error: error instanceof Error ? error.message : 'Could not load bookmarks.' });
            }
            return;
        }

        if (path === '/api/mod-actions') {
            if (!user) return sendJson(res, 401, { error: 'Sign in first.' });
            try {
                sendJson(res, 200, await getModActionList());
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load mod actions:', error);
                sendJson(res, 503, { error: error instanceof Error ? error.message : 'Could not load mod actions.' });
            }
            return;
        }

        if (path === '/api/discord') {
            if (role !== 'owner') return sendJson(res, 403, { error: 'Only owners can post to Discord.' });
            sendJson(res, 200, await getDiscordStatus());
            return;
        }

        if (path === '/api/schedule') {
            if (role !== 'owner') return sendJson(res, 403, { error: 'Only owners can edit the schedule.' });
            const week = new URL(req.url ?? '/', 'http://localhost').searchParams.get('week');
            try {
                sendJson(res, 200, await getSchedule(week));
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load the schedule:', error);
                sendJson(res, 503, { error: 'Could not load the schedule.' });
            }
            return;
        }

        if (path === '/api/settings') {
            if (role !== 'owner') return sendJson(res, 403, { error: 'Only owners can change settings.' });
            try {
                sendJson(res, 200, { settings: await loadSettings() });
            } catch (error: unknown) {
                console.error('[DASHBOARD] Could not load settings:', error);
                sendJson(res, 503, { error: 'Could not load settings.' });
            }
            return;
        }

        if (path === '/api/logs' && req.method === 'GET') {
            if (!user) return sendJson(res, 401, { error: 'Sign in first.' });
            if (role !== 'owner') return sendJson(res, 403, { error: 'Only owners can view logs.' });
            const source = new URL(req.url ?? '/', 'http://localhost').searchParams.get('source');
            streamLogs(req, res, source, securityHeaders);
            return;
        }

        send(res, 404, 'text/plain; charset=utf-8', 'Not found');
        return;
    }

    if (req.method !== 'POST') {
        send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed', { Allow: 'GET, HEAD, POST' });
        return;
    }

    if (!isSameOriginWrite(req)) {
        sendJson(res, 403, { ok: false, message: 'Blocked a request from another site.' });
        return;
    }

    let body: unknown;
    try {
        body = await readJson(req);
    } catch {
        sendJson(res, 400, { ok: false, message: 'Invalid request.' });
        return;
    }

    if (path === '/api/login') {
        const key = typeof (body as { key?: unknown }).key === 'string' ? (body as { key: string }).key : '';
        const result = login(req, key.trim());
        if (!result.ok) {
            console.warn(`[DASHBOARD] Failed sign-in from ${req.socket.remoteAddress}.`);
            sendJson(res, result.status, { ok: false, message: result.message });
            return;
        }
        console.log(`[DASHBOARD] ${result.user} signed in.`);
        sendJson(res, 200, { ok: true, user: result.user }, { 'Set-Cookie': result.cookie });
        return;
    }

    if (path === '/api/logout') {
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': logout(req) });
        return;
    }

    if (path === '/api/discord') {
        if (role !== 'owner') return sendJson(res, 403, { ok: false, message: 'Only owners can post to Discord.' });
        const result = await postAnnouncement(body);
        console.log(`[DASHBOARD] ${user}: discord ${JSON.stringify(body)} -> ${result.message}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
    }

    if (path === '/api/schedule') {
        if (role !== 'owner') return sendJson(res, 403, { ok: false, message: 'Only owners can edit the schedule.' });
        const result = await saveSchedule(body, user!);
        console.log(`[DASHBOARD] ${user}: schedule ${JSON.stringify(body)} -> ${result.message}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
    }

    if (path === '/api/settings') {
        if (role !== 'owner') return sendJson(res, 403, { ok: false, message: 'Only owners can change settings.' });
        const input = (body ?? {}) as { settings?: unknown; reset?: unknown };
        let message: string;
        try {
            if (input.reset === true) await resetSettings();
            else await saveSettings(input.settings, user!);
            message = input.reset === true ? 'Back to the .env values.' : 'Saved. The bot updates within 10 seconds.';
            console.log(`[DASHBOARD] ${user}: settings ${JSON.stringify(body)} -> ${message}`);
            sendJson(res, 200, { ok: true, message, settings: await loadSettings() });
        } catch (error: unknown) {
            console.warn('[DASHBOARD] Settings not saved:', error);
            sendJson(res, 400, { ok: false, message: error instanceof Error ? error.message : 'Could not save settings.' });
        }
        return;
    }

    if (path === '/api/commands') {
        if (!user) return sendJson(res, 401, { ok: false, message: 'Sign in first.' });
        const result = await runDashboardAction(body, user);
        // Every change is logged with who made it.
        console.log(`[DASHBOARD] ${user}: ${JSON.stringify(body)} -> ${result.message}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
    }

    if (path === '/api/regulars') {
        if (!user) return sendJson(res, 401, { ok: false, message: 'Sign in first.' });
        let result;
        try {
            result = await runRegularAction(body);
        } catch (error: unknown) {
            console.error('[DASHBOARD] Regular change failed:', error);
            result = { ok: false, message: 'Could not reach Twitch or the database. Nothing changed.' };
        }
        console.log(`[DASHBOARD] ${user}: regulars ${JSON.stringify(body)} -> ${result.message}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
    }

    if (path === '/api/bookmarks') {
        if (!user) return sendJson(res, 401, { ok: false, message: 'Sign in first.' });
        let result;
        try {
            result = await runBookmarkAction(body);
        } catch (error: unknown) {
            console.error('[DASHBOARD] Bookmark change failed:', error);
            result = { ok: false, message: 'Could not reach the database. Nothing changed.' };
        }
        console.log(`[DASHBOARD] ${user}: bookmarks ${JSON.stringify(body)} -> ${result.message}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
    }

    sendJson(res, 404, { ok: false, message: 'Not found.' });
}

const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
        console.error('[DASHBOARD] Request failed:', error);
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: 'Server error.' });
        else res.end();
    });
});

server.listen(port, host, () => {
    console.log(`[DASHBOARD] Running at http://${host}:${port}`);
    console.log(`[DASHBOARD] ${describeAccess()}`);
});
