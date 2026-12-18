import 'dotenv/config';

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { AccessToken } from '@twurple/auth';

import { saveTwitchToken } from '../command-storage/database/commandStore.ts';
import { pool } from '../command-storage/database/database.ts';

interface TokenResponse {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    scope: string[];
}

interface ValidationResponse {
    client_id: string;
    login?: string;
    user_id?: string;
    scopes: string[];
}

function requireEnv(name: string): string {
    const value = process.env[name]?.trim();

    if (!value) {
        throw new Error(`Missing environment variable: ${name}`);
    }

    return value;
}

async function main(): Promise<void> {
    const clientId = requireEnv('TWITCH_CLIENT_ID');
    const clientSecret = requireEnv('TWITCH_CLIENT_SECRET');
    const botUsername =
        requireEnv('TWITCH_BOT_USERNAME').toLowerCase();

    const redirectUri = process.env.TWITCH_REDIRECT_URI?.trim() || 'https://localhost';
    const expectedCallback = new URL(redirectUri);
    if (
        !['http:', 'https:'].includes(expectedCallback.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(expectedCallback.hostname) ||
        expectedCallback.username || expectedCallback.password ||
        expectedCallback.search || expectedCallback.hash
    ) {
        throw new Error('TWITCH_REDIRECT_URI must be a local HTTP(S) URL without credentials, a query, or a fragment.');
    }

    const requiredScopes = [
        'chat:read',
        'chat:edit',
        'moderator:manage:chat_messages',
        'moderator:manage:banned_users',
        'channel:manage:broadcast',
        ...(process.env.TWITCH_REGULARS_ENABLED === 'true' ? ['moderator:read:followers'] : []),
    ];

    const state = randomBytes(32).toString('hex');

    const authorizationUrl =
        new URL('https://id.twitch.tv/oauth2/authorize');

    authorizationUrl.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: requiredScopes.join(' '),
        force_verify: 'true',
        state,
    }).toString();

    console.log(`Sign into Twitch as ${botUsername}.`);
    console.log('\nOpen this authorization link:\n');
    console.log(authorizationUrl.toString());

    console.log(
        '\nAfter approving, copy the complete redirect URL ' +
        'from the browser address bar.',
    );
    console.log(
        'Paste it only into this terminal, not into chat.',
    );

    const terminal = createInterface({ input: stdin, output: stdout });

    let callbackText: string;

    try {
        callbackText = await terminal.question('\nCallback URL: ');
    } finally {
        terminal.close();
    }

    let callback: URL;

    try {
        callback = new URL(callbackText.trim());
    } catch {
        throw new Error('The callback was not a valid URL.');
    }

    if (
        callback.origin !== expectedCallback.origin ||
        callback.pathname !== expectedCallback.pathname
    ) {
        throw new Error('Unexpected callback address.');
    }

    if (callback.searchParams.get('state') !== state) {
        throw new Error(
            'Authorization state mismatch. Run the script again ' +
            'and use its newly generated link.',
        );
    }

    if (callback.searchParams.has('error')) {
        throw new Error(
            'Twitch authorization was declined or failed.',
        );
    }

    const code = callback.searchParams.get('code');

    if (!code) {
        throw new Error(
            'No authorization code found in the callback URL.',
        );
    }

    const tokenResponse = await fetch(
        'https://id.twitch.tv/oauth2/token',
        {
            method: 'POST',
            body: new URLSearchParams({
                client_id: clientId,
                client_secret: clientSecret,
                code,
                grant_type: 'authorization_code',
                redirect_uri: redirectUri,
            }),
            signal: AbortSignal.timeout(15_000),
        },
    );

    if (!tokenResponse.ok) {
        throw new Error(
            `Token exchange failed: HTTP ${tokenResponse.status}. ` +
            'Run the script again to get a fresh authorization code.',
        );
    }

    const obtainedAt = Date.now();
    const tokens = await tokenResponse.json() as TokenResponse;

    if (
        !tokens.access_token ||
        !tokens.refresh_token ||
        !Number.isFinite(tokens.expires_in) ||
        tokens.expires_in <= 0
    ) {
        throw new Error('Twitch returned incomplete token data.');
    }

    const validationResponse = await fetch(
        'https://id.twitch.tv/oauth2/validate',
        {
            headers: {
                Authorization: `OAuth ${tokens.access_token}`,
            },
            signal: AbortSignal.timeout(15_000),
        },
    );

    if (!validationResponse.ok) {
        throw new Error(
            `New token validation failed: HTTP ` +
            `${validationResponse.status}.`,
        );
    }

    const validation =
        await validationResponse.json() as ValidationResponse;

    if (
        validation.login?.toLowerCase() !== botUsername ||
        !validation.user_id
    ) {
        throw new Error(
            'Authorized account does not match the configured bot. ' +
            'Nothing was saved. Sign into the bot account and retry.',
        );
    }

    if (validation.client_id !== clientId) {
        throw new Error(
            'Client ID mismatch. Nothing was saved.',
        );
    }

    const missingScopes = requiredScopes.filter(
        (scope) => !validation.scopes.includes(scope),
    );

    if (missingScopes.length > 0) {
        throw new Error(
            `Missing permissions: ${missingScopes.join(', ')}. ` +
            'Nothing was saved.',
        );
    }

    const tokenData: AccessToken = {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresIn: tokens.expires_in,
        obtainmentTimestamp: obtainedAt,
        scope: validation.scopes,
    };

    console.log('\nVerified account:', validation.login);
    console.log('Verified scopes:', validation.scopes.join(', '));

    const confirmation = createInterface({
        input: stdin,
        output: stdout,
    });

    let answer: string;

    try {
        answer = await confirmation.question(
            '\nReplace this bot’s saved PostgreSQL credentials? ' +
            'Type SAVE to continue: ',
        );
    } finally {
        confirmation.close();
    }

    if (answer.trim() !== 'SAVE') {
        console.log('Cancelled. No database credentials were changed.');
        return;
    }

    await saveTwitchToken(
        clientId,
        botUsername,
        validation.user_id,
        tokenData,
    );

    console.log('\nNew Twitch credentials saved to PostgreSQL.');
    console.log('No access or refresh tokens were printed.');
}

main()
    .catch((error: unknown) => {
        console.error(
            'Authorization failed:',
            error instanceof Error
                ? error.message
                : 'Unknown error',
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
