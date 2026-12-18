import type { DiscordMessage } from './webhook.ts';

// Builds the go-live message. Edit this file to change how the post looks.

export interface LiveInfo {
    channelName: string;
    title: string | null;
    gameName: string | null;
    twitchUrl: string | null;
    youtubeUrl: string | null;
    ended: boolean;
}

const TWITCH_PURPLE = 0x9146ff;
const ENDED_GRAY = 0x4f545c;

// DISCORD_PING: blank = no ping, "everyone", "here", or a role ID (numbers only).
function ping(): { text: string; allowed: DiscordMessage['allowed_mentions'] } {
    const value = process.env.DISCORD_PING?.trim().toLowerCase() ?? '';
    if (value === 'everyone') return { text: '@everyone ', allowed: { parse: ['everyone'] } };
    if (value === 'here') return { text: '@here ', allowed: { parse: ['everyone'] } };
    if (/^\d{5,25}$/.test(value)) return { text: `<@&${value}> `, allowed: { roles: [value] } };
    return { text: '', allowed: { parse: [] } };
}

export function buildAnnouncement(info: LiveInfo): DiscordMessage {
    const links = [
        info.twitchUrl ? `**Twitch:** ${info.twitchUrl}` : null,
        info.youtubeUrl ? `**YouTube:** ${info.youtubeUrl}` : null,
    ].filter(Boolean).join('\n');

    if (info.ended) {
        return {
            // Editing never re-sends the ping, so it's safe to drop it here.
            content: `${info.channelName} was live. Thanks for watching!`,
            embeds: [{
                title: info.title ?? 'Stream ended',
                description: 'This stream has ended. Catch the next one!',
                color: ENDED_GRAY,
            }],
            allowed_mentions: { parse: [] },
        };
    }

    const { text, allowed } = ping();
    return {
        content: `${text}${info.channelName} is live!`,
        embeds: [{
            title: info.title ?? `${info.channelName} is live`,
            url: info.twitchUrl ?? info.youtubeUrl ?? undefined,
            description: [info.gameName ? `Playing **${info.gameName}**` : null, links].filter(Boolean).join('\n\n'),
            color: TWITCH_PURPLE,
        }],
        allowed_mentions: allowed,
    };
}
