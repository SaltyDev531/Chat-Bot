import 'dotenv/config';

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

import { pool } from '../command-storage/database/database.ts';
import { saveYouTubeToken } from '../command-storage/database/youtubeTokenStore.ts';
import { TOKEN_URL, YOUTUBE_SCOPE, YouTubeApi } from '../src/youtube/youtubeApi.ts';

function requireEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing environment variable: ${name}`);
    return value;
}

async function main(): Promise<void> {
    const clientId = requireEnv('YOUTUBE_CLIENT_ID');
    const clientSecret = requireEnv('YOUTUBE_CLIENT_SECRET');
    // Desktop OAuth clients accept any loopback port without registering it.
    const redirectUri = process.env.YOUTUBE_REDIRECT_URI?.trim() || 'http://127.0.0.1:8080';
    const state = randomBytes(32).toString('hex');

    const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorizationUrl.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: YOUTUBE_SCOPE,
        access_type: 'offline',
        prompt: 'consent',
        state,
    }).toString();

    console.log('Sign into Google as the BOT account and pick the bot\'s YouTube channel.');
    console.log('\nOpen this authorization link:\n');
    console.log(authorizationUrl.toString());
    console.log('\nAfter approving, the page will fail to load. Copy the complete URL from the address bar.');

    const rl = createInterface({ input: stdin, output: stdout });
    try {
        const pasted = new URL((await rl.question('\nPaste the redirect URL: ')).trim());
        if (pasted.searchParams.get('state') !== state) {
            throw new Error('State did not match. Start over with a fresh link.');
        }
        const code = pasted.searchParams.get('code');
        if (!code) throw new Error(`No code in URL. Google said: ${pasted.searchParams.get('error') ?? 'nothing'}`);

        const response = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                code,
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uri: redirectUri,
                grant_type: 'authorization_code',
            }),
        });
        if (!response.ok) throw new Error(`Token exchange failed: ${response.status} ${await response.text()}`);

        const token = await response.json() as { refresh_token?: string; scope: string };
        if (!token.refresh_token) {
            throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and try again.');
        }
        if (!token.scope.split(' ').includes(YOUTUBE_SCOPE)) {
            throw new Error('The YouTube permission was not granted. Try again and allow it.');
        }

        const api = new YouTubeApi(clientId, clientSecret, token.refresh_token, 100);
        const channel = await api.getMyChannel();
        console.log(`\nAuthorized as YouTube channel: ${channel.title} (${channel.id})`);

        const answer = await rl.question('Type SAVE to store these credentials in PostgreSQL: ');
        if (answer.trim() !== 'SAVE') {
            console.log('Not saved.');
            return;
        }
        await saveYouTubeToken(clientId, {
            botChannelId: channel.id,
            botChannelTitle: channel.title,
            refreshToken: token.refresh_token,
        });
        console.log('Saved. Make sure this channel is a moderator on the streamer\'s channel.');
    } finally {
        rl.close();
        await pool.end();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
