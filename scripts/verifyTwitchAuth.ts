import 'dotenv/config';

import { loadTwitchToken } from '../command-storage/database/commandStore.ts';
import { pool } from '../command-storage/database/database.ts';

interface TokenValidation {
    client_id: string;
    login?: string | null;
    user_id?: string | null;
    scopes: string[];
    expires_in: number;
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
    const botUsername =
        requireEnv('TWITCH_BOT_USERNAME').toLowerCase();

    const token = await loadTwitchToken(clientId, botUsername);

    if (!token) {
        console.error(
            'No PostgreSQL token was found for this client ID and bot username.',
        );
        console.error(
            'This script does not fall back to JSON or .env tokens.',
        );

        process.exitCode = 1;
        return;
    }

    const response = await fetch(
        'https://id.twitch.tv/oauth2/validate',
        {
            headers: {
                Authorization: `OAuth ${token.accessToken}`,
            },
            signal: AbortSignal.timeout(15_000),
        },
    );

    if (response.status === 401) {
        console.error(
            'The PostgreSQL access token is invalid or expired.',
        );
        console.error(
            'This script does not refresh tokens. The bot may be able ' +
            'to refresh an expired token using its saved refresh token.',
        );

        process.exitCode = 1;
        return;
    }

    if (!response.ok) {
        throw new Error(
            `Twitch validation returned HTTP ${response.status}.`,
        );
    }

    const validation =
        await response.json() as TokenValidation;

    const accountMatches =
        validation.login?.toLowerCase() === botUsername;

    const clientMatches =
        validation.client_id === clientId;

    const canDeleteMessages =
        validation.scopes.includes(
            'moderator:manage:chat_messages',
        );

    const canTimeoutUsers =
        validation.scopes.includes(
            'moderator:manage:banned_users',
        );

    console.log('Token source: PostgreSQL');
    console.log('Authorized account:', validation.login ?? '(none)');
    console.log('User ID:', validation.user_id ?? '(none)');
    console.log('Expected bot account:', botUsername);
    console.log('Account matches:', accountMatches);
    console.log('Client ID matches:', clientMatches);
    console.log('Expires in seconds:', validation.expires_in);
    console.log('Message deletion permission:', canDeleteMessages);
    console.log('Timeout permission:', canTimeoutUsers);

    console.log('\nGranted scopes:');

    for (const scope of [...validation.scopes].sort()) {
        console.log(`  ${scope}`);
    }

    if (!accountMatches || !clientMatches || !canDeleteMessages) {
        console.error('\nAuthorization check FAILED.');

        if (!accountMatches) {
            console.error('- Token belongs to a different account.');
        }

        if (!clientMatches) {
            console.error('- Token belongs to a different application.');
        }

        if (!canDeleteMessages) {
            console.error(
                '- Saved token lacks moderator:manage:chat_messages.',
            );
        }

        process.exitCode = 1;
        return;
    }

    console.log(
        '\nAuthorization check PASSED for message-deletion permission.',
    );
}

main()
    .catch((error: unknown) => {
        console.error(
            'Verification failed:',
            error instanceof Error
                ? error.message
                : 'Unknown error',
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });