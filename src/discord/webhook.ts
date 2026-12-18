// Minimal Discord webhook client: post a message, then edit it later.

export interface DiscordMessage {
    content?: string;
    embeds?: unknown[];
    allowed_mentions?: { parse?: ('everyone' | 'roles' | 'users')[]; roles?: string[] };
}

export function webhookUrl(): string {
    const raw = process.env.DISCORD_WEBHOOK_URL?.trim();
    if (!raw) throw new Error('Set DISCORD_WEBHOOK_URL in .env.');
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !/^(discord|discordapp)\.com$/.test(url.hostname) || !url.pathname.startsWith('/api/webhooks/')) {
        throw new Error('DISCORD_WEBHOOK_URL must be a Discord webhook URL (https://discord.com/api/webhooks/...).');
    }
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`;
}

async function send(method: 'POST' | 'PATCH', url: string, body: DiscordMessage): Promise<{ id: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (response.status === 429) {
            // Discord rate limit: wait the time it asks for, then retry.
            const data = await response.json().catch(() => ({})) as { retry_after?: number };
            await new Promise(resolve => setTimeout(resolve, Math.ceil((data.retry_after ?? 1) * 1000)));
            continue;
        }
        if (!response.ok) {
            throw new Error(`Discord webhook ${method} failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
        }
        return await response.json() as { id: string };
    }
    throw new Error('Discord kept rate limiting the webhook.');
}

export function postMessage(message: DiscordMessage): Promise<{ id: string }> {
    // ?wait=true makes Discord return the message, so we can edit it later.
    return send('POST', `${webhookUrl()}?wait=true`, message);
}

export function editMessage(messageId: string, message: DiscordMessage): Promise<{ id: string }> {
    return send('PATCH', `${webhookUrl()}/messages/${encodeURIComponent(messageId)}`, message);
}
