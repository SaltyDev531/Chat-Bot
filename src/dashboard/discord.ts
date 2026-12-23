// Posts announcements from the dashboard as the Discord bot, using Discord's HTTP API.

const API = 'https://discord.com/api/v10';
const MAX_LENGTH = 2000;

type Ping = 'none' | 'here' | 'everyone' | 'role';

function settings() {
    const token = process.env.DISCORD_BOT_TOKEN?.trim();
    const channelId = process.env.DISCORD_ANNOUNCE_CHANNEL_ID?.trim();
    // Separate from DISCORD_PING, which is who go-live posts ping.
    const role = process.env.DISCORD_ANNOUNCE_ROLE_ID?.trim() ?? '';
    return {
        token,
        channelId: channelId && /^\d{5,25}$/.test(channelId) ? channelId : undefined,
        roleId: /^\d{5,25}$/.test(role) ? role : undefined,
    };
}

export class DiscordError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export async function discord<T>(token: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const response = await fetch(`${API}${path}`, {
        method,
        headers: {
            Authorization: `Bot ${token}`,
            'User-Agent': 'DiscordBot (https://github.com/SaltyDev531/Chat-Bot, 1.0)',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return (await response.json()) as T;

    const reasons: Record<number, string> = {
        401: 'Discord rejected the bot token. Check DISCORD_BOT_TOKEN.',
        403: "The bot isn't allowed to do that. Check its permissions in that channel.",
        404: "Discord can't find that channel. Check DISCORD_ANNOUNCE_CHANNEL_ID.",
        429: 'Discord is rate limiting the bot. Wait a moment and try again.',
    };
    throw new DiscordError(response.status, reasons[response.status] ?? `Discord returned an error (${response.status}).`);
}

// Tells the page where a post would go, so it's clear which server is selected.
export async function getDiscordStatus() {
    const { token, channelId, roleId } = settings();
    if (!token || !channelId) {
        return { ready: false, message: 'Set DISCORD_BOT_TOKEN and DISCORD_ANNOUNCE_CHANNEL_ID in .env, then restart the dashboard.' };
    }
    try {
        const channel = await discord<{ name?: string; guild_id?: string }>(token, `/channels/${channelId}`);
        const guild = channel.guild_id
            ? await discord<{ name?: string }>(token, `/guilds/${channel.guild_id}`)
            : undefined;
        return { ready: true, message: `Posting to #${channel.name} in ${guild?.name ?? 'Discord'}`, hasRole: Boolean(roleId) };
    } catch (error: unknown) {
        return { ready: false, message: error instanceof Error ? error.message : 'Could not reach Discord.' };
    }
}

export async function postAnnouncement(body: unknown): Promise<{ ok: boolean; message: string }> {
    const { token, channelId, roleId } = settings();
    if (!token || !channelId) return { ok: false, message: 'Discord is not set up.' };

    const input = (body ?? {}) as { message?: unknown; ping?: unknown };
    const text = typeof input.message === 'string' ? input.message.trim() : '';
    const ping = input.ping as Ping;
    if (!text) return { ok: false, message: 'Write a message first.' };
    if (!['none', 'here', 'everyone', 'role'].includes(ping)) return { ok: false, message: 'Choose who to ping.' };
    if (ping === 'role' && !roleId) return { ok: false, message: 'Set DISCORD_ANNOUNCE_ROLE_ID to a role ID.' };

    const prefix = ping === 'none' ? '' : ping === 'role' ? `<@&${roleId}>\n` : `@${ping}\n`;
    // Pings come only from the dropdown, so an @everyone typed in the message stays plain text.
    const content = prefix + text.replace(/@(everyone|here)/g, '@\u200b$1');
    if (content.length > MAX_LENGTH) return { ok: false, message: `Discord messages are limited to ${MAX_LENGTH} characters.` };

    const allowed_mentions =
        ping === 'role' ? { parse: [], roles: [roleId] }
        : ping === 'none' ? { parse: [] }
        : { parse: ['everyone'] };

    try {
        await discord(token, `/channels/${channelId}/messages`, { content, allowed_mentions });
        return { ok: true, message: 'Posted to Discord.' };
    } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : 'Could not reach Discord.' };
    }
}
