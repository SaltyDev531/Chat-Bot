// Settings that can be changed from the dashboard while the bot is running.
// .env supplies the defaults; only values changed on the dashboard are stored in PostgreSQL.

import { pool } from '../command-storage/database/database.ts';
import { getCommand } from '../command-storage/database/commandStore.ts';
import { loadChannelConfig } from './config.ts';
import { isReservedCommand } from './commandNames.ts';

export interface BotSettings {
    welcomeEnabled: boolean;
    welcomeText: string;
    linkWarningText: string;
    autoCommands: string[];
    autoMinLines: number;
    autoWindowSeconds: number;
    autoCooldownSeconds: number;
}

const NUMBER_LIMITS = {
    autoMinLines: ['Chat lines', 1000],
    autoWindowSeconds: ['Time window', 86_400],
    autoCooldownSeconds: ['Cooldown', 604_800],
} as const;

const MAX_TEXT = 300;

export function defaultSettings(env: Readonly<Record<string, string | undefined>> = process.env): BotSettings {
    const channel = loadChannelConfig(env);
    return {
        welcomeEnabled: env.TWITCH_FIRST_CHAT_WELCOME !== 'false',
        welcomeText: 'Hey @{user}, welcome to the stream. Thanks for joining.',
        linkWarningText: '@{user}, your message was removed. Please ask a moderator for permission before posting links.',
        autoCommands: channel.autoCommands,
        autoMinLines: channel.autoMinLines,
        autoWindowSeconds: channel.autoWindowMs / 1000,
        autoCooldownSeconds: channel.autoCooldownMs / 1000,
    };
}

export const fillUser = (text: string, username: string): string => text.replaceAll('{user}', () => username);

let table: Promise<unknown> | undefined;
function ensureTable(): Promise<unknown> {
    table ??= pool.query(`
        CREATE TABLE IF NOT EXISTS bot_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            overrides JSONB NOT NULL,
            updated_by TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `).catch((error: unknown) => {
        table = undefined;
        throw error;
    });
    return table;
}

export async function loadSettings(): Promise<BotSettings> {
    await ensureTable();
    const result = await pool.query<{ overrides: Partial<BotSettings> }>('SELECT overrides FROM bot_settings WHERE id = 1');
    return { ...defaultSettings(), ...result.rows[0]?.overrides };
}

function checkText(value: unknown, label: string): string {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > MAX_TEXT) throw new Error(`${label} must be 1 to ${MAX_TEXT} characters.`);
    // Twitch treats a leading slash or dot as a chat command.
    if (/^[./]/.test(text)) throw new Error(`${label} cannot start with "/" or ".".`);
    return text;
}

async function checkSettings(input: unknown): Promise<BotSettings> {
    const data = (input ?? {}) as Partial<Record<keyof BotSettings, unknown>>;
    if (typeof data.welcomeEnabled !== 'boolean' || !Array.isArray(data.autoCommands)) {
        throw new Error('Some settings are missing. Reload the page.');
    }

    const names = [...new Set(data.autoCommands.map(name => String(name).trim().replace(/^!/, '').toLowerCase()).filter(Boolean))];
    if (names.length > 20) throw new Error('Choose up to 20 auto-post commands.');
    for (const name of names) {
        if (!/^[a-z0-9_]{1,32}$/.test(name) || isReservedCommand(name) || (await getCommand(name))?.name !== name) {
            throw new Error(`!${name} is not a saved command (use its main name, not an alias).`);
        }
    }

    const numbers = {} as Record<keyof typeof NUMBER_LIMITS, number>;
    for (const [key, [label, max]] of Object.entries(NUMBER_LIMITS) as [keyof typeof NUMBER_LIMITS, readonly [string, number]][]) {
        const value = data[key];
        if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) {
            throw new Error(`${label} must be a whole number from 1 to ${max}.`);
        }
        numbers[key] = value as number;
    }

    return {
        welcomeEnabled: data.welcomeEnabled,
        welcomeText: checkText(data.welcomeText, 'The welcome message'),
        linkWarningText: checkText(data.linkWarningText, 'The link warning'),
        autoCommands: names,
        ...numbers,
    };
}

export async function saveSettings(input: unknown, user: string): Promise<void> {
    const settings = await checkSettings(input);
    const defaults = defaultSettings();
    // Keep only real changes, so editing .env still works for everything else.
    const overrides = Object.fromEntries(Object.entries(settings).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key as keyof BotSettings]),
    ));
    await ensureTable();
    await pool.query(
        `INSERT INTO bot_settings (id, overrides, updated_by) VALUES (1, $1, $2)
         ON CONFLICT (id) DO UPDATE SET overrides = $1, updated_by = $2, updated_at = NOW()`,
        [JSON.stringify(overrides), user],
    );
}

export async function resetSettings(): Promise<void> {
    await ensureTable();
    await pool.query('DELETE FROM bot_settings WHERE id = 1');
}

// The bot keeps a copy in memory and re-reads it, so changes apply without a restart.
export async function watchSettings(intervalMs = 10_000): Promise<() => BotSettings> {
    let current = await loadSettings();
    setInterval(() => {
        loadSettings()
            .then(settings => { current = settings; })
            .catch((error: unknown) => console.error('[SETTINGS] Could not reload settings:', error));
    }, intervalMs).unref();
    return () => current;
}
