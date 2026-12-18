// Asks Twitch directly whether the channel is live, so the dashboard is right
// even when the bot wasn't running to close the last stream session.

const CACHE_MS = 30_000;

export interface LiveCheck {
    live: boolean;
    startedAt: string | null;
    streamId: string | null;
}

let appToken: { value: string; expiresAt: number } | undefined;
const cache = new Map<string, { expiresAt: number; result: LiveCheck }>();

async function getAppToken(clientId: string, clientSecret: string): Promise<string> {
    if (appToken && Date.now() < appToken.expiresAt - 60_000) return appToken.value;

    const response = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: 'client_credentials',
        }).toString(),
    });
    if (!response.ok) throw new Error(`Twitch app token request failed (${response.status}).`);

    const data = await response.json() as { access_token: string; expires_in: number };
    appToken = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return appToken.value;
}

// Returns undefined if Twitch can't be reached, so the caller can fall back to the database.
export async function checkTwitchLive(broadcasterId: string): Promise<LiveCheck | undefined> {
    const clientId = process.env.TWITCH_CLIENT_ID?.trim();
    const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return undefined;

    const cached = cache.get(broadcasterId);
    if (cached && cached.expiresAt > Date.now()) return cached.result;

    try {
        const token = await getAppToken(clientId, clientSecret);
        const url = new URL('https://api.twitch.tv/helix/streams');
        url.searchParams.set('user_id', broadcasterId);

        const response = await fetch(url, {
            headers: { 'Client-Id': clientId, Authorization: `Bearer ${token}` },
        });
        if (response.status === 401) appToken = undefined;
        if (!response.ok) throw new Error(`Twitch stream check failed (${response.status}).`);

        const data = await response.json() as { data: { id: string; type: string; started_at: string }[] };
        const stream = data.data.find(item => item.type === 'live');
        const result = { live: Boolean(stream), startedAt: stream?.started_at ?? null, streamId: stream?.id ?? null };
        cache.set(broadcasterId, { expiresAt: Date.now() + CACHE_MS, result });
        return result;
    } catch (error: unknown) {
        console.error('[DASHBOARD] Could not check Twitch live status:', error instanceof Error ? error.message : error);
        return undefined;
    }
}
