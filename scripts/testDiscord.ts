import 'dotenv/config';

import { buildAnnouncement } from '../src/discord/announcement.ts';
import { postMessage } from '../src/discord/webhook.ts';

// Posts a sample go-live message so you can check the webhook and the look without going live.
// Usage: pnpm discord:test   (add --ping to include DISCORD_PING; it's off by default)

const login = process.env.TWITCH_CHANNEL_LOGIN?.trim().toLowerCase() || 'yourchannel';
if (!process.argv.includes('--ping')) process.env.DISCORD_PING = '';

const message = await postMessage(buildAnnouncement({
    channelName: login,
    title: 'Test announcement from Chat Bot',
    gameName: 'Software and Game Development',
    twitchUrl: `https://twitch.tv/${login}`,
    youtubeUrl: process.env.YOUTUBE_CHANNEL_ID?.trim()
        ? `https://www.youtube.com/channel/${process.env.YOUTUBE_CHANNEL_ID.trim()}/live`
        : null,
    ended: false,
}));
console.log(`Posted test message ${message.id}. Delete it in Discord when you're done.`);
