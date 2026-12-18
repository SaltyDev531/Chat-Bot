import 'dotenv/config';

function requireEnv(name: string): string {
    const value = process.env[name]?.trim();

    if (!value) {
        throw new Error(`Missing environment variable: ${name}`);
    }

    return value;
}

async function main() {
    const body = new URLSearchParams({
        client_id: requireEnv('TWITCH_CLIENT_ID'),
        client_secret: requireEnv('TWITCH_CLIENT_SECRET'),
        code: requireEnv('TWITCH_AUTH_CODE'),
        grant_type: 'authorization_code',
        redirect_uri: requireEnv('TWITCH_REDIRECT_URI'),
    });

    const response = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
    });

    const data = await response.json();

    if (!response.ok) {
        console.error('Token exchange failed:', response.status, data);
        process.exitCode = 1;
        return;
    }

    console.log(JSON.stringify(data, null, 2));
}

main().catch((error: unknown) => {
    console.error('Request failed:', error);
    process.exitCode = 1;
})