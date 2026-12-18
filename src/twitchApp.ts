// Small Twitch API helper using an app access token (TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET).
// Used by the dashboard and the Discord notifier for read-only lookups. No user login needed.

export interface TwitchUser {
    id: string;
    login: string;
    displayName: string;
}

export interface TwitchLiveStream {
    id: string;
    title: string;
    gameName: string;
    startedAt: string;
}

const USER_CACHE_MS = 60 * 60_000;

let appToken: { value: string; expiresAt: number } | undefined;
const usersById = new Map<string, { expiresAt: number; user: TwitchUser | null }>();
let broadcaster: { login: string; user: TwitchUser } | undefined;

function credentials(): { clientId: string; clientSecret: string } {
    const clientId = process.env.TWITCH_CLIENT_ID?.trim();
    const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) throw new Error('TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET must be set in .env.');
    return { clientId, clientSecret };
}

async function getAppToken(): Promise<string> {
    if (appToken && Date.now() < appToken.expiresAt - 60_000) return appToken.value;
    const { clientId, clientSecret } = credentials();

    const response = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }).toString(),
    });
    if (!response.ok) throw new Error(`Twitch app token request failed (${response.status}).`);

    const data = await response.json() as { access_token: string; expires_in: number };
    appToken = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return appToken.value;
}

async function helix<T>(path: string, params: [string, string][]): Promise<T> {
    const url = new URL(`https://api.twitch.tv/helix/${path}`);
    for (const [key, value] of params) url.searchParams.append(key, value);

    for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(url, {
            headers: { 'Client-Id': credentials().clientId, Authorization: `Bearer ${await getAppToken()}` },
        });
        if (response.status === 401 && attempt === 0) {
            appToken = undefined; // Token expired early; get a new one and retry once.
            continue;
        }
        if (!response.ok) throw new Error(`Twitch API ${path} failed (${response.status}).`);
        return await response.json() as T;
    }
    throw new Error(`Twitch API ${path} failed.`);
}

interface HelixUser { id: string; login: string; display_name: string }

function toUser(user: HelixUser): TwitchUser {
    return { id: user.id, login: user.login, displayName: user.display_name };
}

export async function getUserByLogin(login: string): Promise<TwitchUser | null> {
    const data = await helix<{ data: HelixUser[] }>('users', [['login', login.toLowerCase()]]);
    const user = data.data[0] ? toUser(data.data[0]) : null;
    if (user) usersById.set(user.id, { expiresAt: Date.now() + USER_CACHE_MS, user });
    return user;
}

// Looks up many users at once (cached for an hour). Missing or deleted accounts come back as null.
export async function getUsersByIds(ids: string[]): Promise<Map<string, TwitchUser | null>> {
    const now = Date.now();
    const result = new Map<string, TwitchUser | null>();
    const missing: string[] = [];

    for (const id of new Set(ids)) {
        const cached = usersById.get(id);
        if (cached && cached.expiresAt > now) result.set(id, cached.user);
        else missing.push(id);
    }

    // Twitch allows up to 100 IDs per request.
    for (let i = 0; i < missing.length; i += 100) {
        const batch = missing.slice(i, i + 100);
        const data = await helix<{ data: HelixUser[] }>('users', batch.map(id => ['id', id]));
        const found = new Map(data.data.map(user => [user.id, toUser(user)]));
        for (const id of batch) {
            const user = found.get(id) ?? null;
            usersById.set(id, { expiresAt: now + USER_CACHE_MS, user });
            result.set(id, user);
        }
    }
    return result;
}

// The channel from TWITCH_CHANNEL_LOGIN.
export async function getBroadcaster(): Promise<TwitchUser> {
    const login = process.env.TWITCH_CHANNEL_LOGIN?.trim().replace(/^#/, '').toLowerCase();
    if (!login) throw new Error('Set TWITCH_CHANNEL_LOGIN in .env.');
    if (broadcaster?.login === login) return broadcaster.user;

    const user = await getUserByLogin(login);
    if (!user) throw new Error(`Twitch channel not found: ${login}`);
    broadcaster = { login, user };
    return user;
}

export async function getLiveStream(userId: string): Promise<TwitchLiveStream | null> {
    const data = await helix<{ data: { id: string; type: string; title: string; game_name: string; started_at: string }[] }>(
        'streams', [['user_id', userId]],
    );
    const stream = data.data.find(item => item.type === 'live');
    return stream ? { id: stream.id, title: stream.title, gameName: stream.game_name, startedAt: stream.started_at } : null;
}

const VOD_CACHE_MS = 10 * 60_000;
let vodCache: { userId: string; expiresAt: number; vods: Map<string, string> } | undefined;

// Stream ID -> VOD ID for the VODs Twitch still has (up to the newest 100).
// A stream missing from this map has no VOD any more, which is how the dashboard
// knows to hide a dead link. Cached for 10 minutes.
export async function getArchiveVods(userId: string): Promise<Map<string, string>> {
    if (vodCache?.userId === userId && vodCache.expiresAt > Date.now()) return vodCache.vods;

    const data = await helix<{ data: { id: string; stream_id: string | null }[] }>(
        'videos', [['user_id', userId], ['type', 'archive'], ['first', '100']],
    );
    const vods = new Map<string, string>();
    for (const video of data.data) {
        if (video.stream_id) vods.set(video.stream_id, video.id);
    }
    vodCache = { userId, expiresAt: Date.now() + VOD_CACHE_MS, vods };
    return vods;
}
