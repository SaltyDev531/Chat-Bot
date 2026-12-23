// Health alerts, sent as Discord direct messages from your bot.
// Off until DISCORD_BOT_TOKEN and DISCORD_ALERT_USER_IDS are both set.

import { discord, DiscordError } from './dashboard/discord.ts';

function settings() {
    return {
        token: process.env.DISCORD_BOT_TOKEN?.trim(),
        userIds: (process.env.DISCORD_ALERT_USER_IDS ?? '')
            .split(',')
            .map(id => id.trim())
            .filter(id => /^\d{5,25}$/.test(id)),
    };
}

export function alertsConfigured(): boolean {
    const { token, userIds } = settings();
    return Boolean(token && userIds.length);
}

// Never throws: a failed alert must not take down the thing it is reporting on.
// Returns true only if everyone listed got the message.
export async function sendAlert(text: string): Promise<boolean> {
    const { token, userIds } = settings();
    if (!token || !userIds.length) return false;

    let delivered = true;
    for (const userId of userIds) {
        try {
            const channel = await discord<{ id: string }>(token, '/users/@me/channels', { recipient_id: userId });
            await discord(token, `/channels/${channel.id}/messages`, { content: text, allowed_mentions: { parse: [] } });
        } catch (error: unknown) {
            delivered = false;
            const reason = error instanceof DiscordError && error.status === 403
                ? 'Discord blocked the DM. You need to share a server with the bot and allow direct messages from it.'
                : error instanceof Error ? error.message : error;
            console.error(`[ALERTS] Could not message ${userId}:`, reason);
        }
    }
    return delivered;
}
