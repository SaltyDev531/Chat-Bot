import { isReservedCommand } from './commandNames.ts';

type Environment = Readonly<Record<string, string | undefined>>;

export function positiveInteger(env: Environment, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
    const raw = env[name]?.trim();
    if (!raw) return fallback;

    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) {
        throw new Error(`${name} must be a positive whole number no greater than ${max}.`);
    }
    return value;
}

export function loadChannelConfig(env: Environment) {
    const channelLogin = env.TWITCH_CHANNEL_LOGIN?.trim().replace(/^#/, '').toLowerCase();
    if (!channelLogin || !/^[a-z0-9_]{1,25}$/.test(channelLogin)) {
        throw new Error('Set TWITCH_CHANNEL_LOGIN to your Twitch channel login in .env.');
    }

    const configuredCommands = (env.TWITCH_AUTO_COMMANDS ?? '')
        .split(',')
        .map(name => name.trim().replace(/^!/, '').toLowerCase())
        .filter(name => name !== '');
    for (const name of configuredCommands) {
        if (!/^[a-z0-9_]{1,32}$/.test(name)) {
            throw new Error(`Invalid name in TWITCH_AUTO_COMMANDS: ${name}. Use saved command names separated by commas.`);
        }
        if (isReservedCommand(name)) {
            throw new Error(`TWITCH_AUTO_COMMANDS cannot include built-in command !${name}.`);
        }
    }

    const maxSeconds = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);
    return {
        channelLogin,
        autoCommands: [...new Set(configuredCommands)],
        autoMinLines: positiveInteger(env, 'TWITCH_AUTO_MIN_LINES', 5),
        autoWindowMs: positiveInteger(env, 'TWITCH_AUTO_WINDOW_SECONDS', 600, maxSeconds) * 1_000,
        autoCooldownMs: positiveInteger(env, 'TWITCH_AUTO_COOLDOWN_SECONDS', 1_200, maxSeconds) * 1_000,
    };
}

export function loadRegularsConfig(env: Environment) {
    const windowDays = positiveInteger(env, 'TWITCH_REGULARS_WINDOW_DAYS', 30, 3650);
    return {
        minStreams: positiveInteger(env, 'TWITCH_REGULARS_MIN_STREAMS', 3, 1000),
        windowMs: windowDays * 24 * 60 * 60_000,
        followDaysMs: positiveInteger(env, 'TWITCH_REGULARS_MIN_FOLLOW_DAYS', 30, 3650) * 24 * 60 * 60_000,
    };
}