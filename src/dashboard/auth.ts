import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

// People who can sign in, from .env: DASHBOARD_USERS=alice:key1,friend:key2
// Generate a key with: openssl rand -base64 32
interface DashboardUser {
    name: string;
    keyHash: Buffer;
}

const SESSION_COOKIE = 'chatbot_session';
const SESSION_DAYS = 30;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
export const LOCAL_USER = 'pi-screen';

function hash(value: string): Buffer {
    return createHash('sha256').update(value).digest();
}

function loadUsers(raw: string | undefined): DashboardUser[] {
    const users: DashboardUser[] = [];
    for (const entry of (raw ?? '').split(',').map(part => part.trim()).filter(Boolean)) {
        const separator = entry.indexOf(':');
        const name = entry.slice(0, separator).trim().toLowerCase();
        const key = entry.slice(separator + 1).trim();
        if (separator < 1 || !/^[a-z0-9_-]{1,32}$/.test(name)) {
            throw new Error(`DASHBOARD_USERS entry "${entry.slice(0, 20)}..." must look like name:key.`);
        }
        if (key.length < 24) {
            throw new Error(`The dashboard key for ${name} must be at least 24 characters. Use: openssl rand -base64 32`);
        }
        if (name === LOCAL_USER) throw new Error(`${LOCAL_USER} is reserved for the Pi's own screen.`);
        users.push({ name, keyHash: hash(key) });
    }
    return users;
}

const users = loadUsers(process.env.DASHBOARD_USERS);
const trustLocal = process.env.DASHBOARD_TRUST_LOCAL?.trim() !== 'false';
const allowAnyNetwork = process.env.DASHBOARD_ALLOW_ANY_NETWORK?.trim() === 'true';

const sessions = new Map<string, { user: string; expiresAt: number }>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function clientAddress(req: IncomingMessage): string {
    return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

function isLoopback(address: string): boolean {
    return address === '::1' || /^127\./.test(address);
}

// Tailscale gives devices addresses in 100.64.0.0/10 and fd7a:115c:a1e0::/48.
function isTailscale(address: string): boolean {
    const ipv4 = /^100\.(\d{1,3})\./.exec(address);
    if (ipv4) {
        const second = Number(ipv4[1]);
        return second >= 64 && second <= 127;
    }
    return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

export function isAllowedNetwork(req: IncomingMessage): boolean {
    const address = clientAddress(req);
    return allowAnyNetwork || isLoopback(address) || isTailscale(address);
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
    for (const part of (req.headers.cookie ?? '').split(';')) {
        const [key, ...rest] = part.trim().split('=');
        if (key === name) return rest.join('=');
    }
    return undefined;
}

// Returns who is making the request, or undefined if they need to sign in.
export function identify(req: IncomingMessage): string | undefined {
    if (trustLocal && (isLoopback(clientAddress(req)) || isTailscale(clientAddress(req)))) return LOCAL_USER;

    const sessionId = readCookie(req, SESSION_COOKIE);
    if (!sessionId) return undefined;

    const session = sessions.get(sessionId);
    if (!session) return undefined;
    if (session.expiresAt <= Date.now()) {
        sessions.delete(sessionId);
        return undefined;
    }
    return session.user;
}

export type LoginResult =
    | { ok: true; user: string; cookie: string }
    | { ok: false; status: number; message: string };

export function login(req: IncomingMessage, key: string): LoginResult {
    const address = clientAddress(req);
    const now = Date.now();
    let attempts = loginAttempts.get(address);
    if (!attempts || attempts.resetAt <= now) {
        attempts = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        loginAttempts.set(address, attempts);
    }
    if (attempts.count >= LOGIN_MAX_ATTEMPTS) {
        return { ok: false, status: 429, message: 'Too many attempts. Try again in 15 minutes.' };
    }
    attempts.count++;

    // Compare hashes so every check takes the same time.
    const attempt = hash(key);
    const user = users.find(candidate => timingSafeEqual(candidate.keyHash, attempt));
    if (!user) return { ok: false, status: 401, message: 'That key did not match.' };

    loginAttempts.delete(address);
    const sessionId = randomBytes(32).toString('base64url');
    sessions.set(sessionId, { user: user.name, expiresAt: now + SESSION_DAYS * 86_400_000 });

    return {
        ok: true,
        user: user.name,
        cookie: `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86_400}`,
    };
}

export function logout(req: IncomingMessage): string {
    const sessionId = readCookie(req, SESSION_COOKIE);
    if (sessionId) sessions.delete(sessionId);
    return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

// Blocks other websites from sending changes through a signed-in browser.
export function isSameOriginWrite(req: IncomingMessage): boolean {
    if (req.headers['x-chatbot-dashboard'] !== '1') return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        return new URL(origin).host === req.headers.host;
    } catch {
        return false;
    }
}

export function describeAccess(): string {
    const people = users.length ? users.map(user => user.name).join(', ') : 'nobody (set DASHBOARD_USERS)';
    return `Sign-in keys for: ${people}. Pi screen ${trustLocal ? 'trusted' : 'needs a key'}.` +
        (allowAnyNetwork ? ' WARNING: any network allowed.' : ' Network: this Pi and Tailscale only.');
}
