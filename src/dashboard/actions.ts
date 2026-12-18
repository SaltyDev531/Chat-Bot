import { handleCommand } from '../commandHandler.ts';
import { setCommandEnabled, getCommand } from '../../command-storage/database/commandStore.ts';

export type DashboardAction =
    | { action: 'add'; name: string; response: string }
    | { action: 'edit'; name: string; response: string }
    | { action: 'delete'; name: string }
    | { action: 'addalias'; alias: string; name: string }
    | { action: 'deletealias'; alias: string }
    | { action: 'enable' | 'disable'; name: string };

export interface ActionResult {
    ok: boolean;
    message: string;
}

const NAME = /^[a-z0-9_]{1,32}$/i;

function cleanName(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const name = value.trim().replace(/^!/, '').toLowerCase();
    return NAME.test(name) ? name : undefined;
}

// Chat messages are one line, so join any line breaks typed in the dashboard.
function cleanResponse(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const response = value.replace(/\s+/g, ' ').trim();
    return response || undefined;
}

// Runs the same code as typing !addcommand etc. in chat, so the rules always match.
async function runChatCommand(chatText: string, user: string): Promise<ActionResult> {
    const reply = await handleCommand(chatText, user, {
        canManageCommands: true,
        platform: 'twitch',
        channel: 'dashboard',
    });
    // Chat replies mention chat commands; point dashboard users at the right button instead.
    const message = (reply ?? 'Nothing changed.')
        .replace(' Use !editcommand.', ' Tap it in the list to edit.')
        .replace(' Use !addcommand.', '');
    return { ok: /^(Added|Updated|Deleted)\b/.test(message), message };
}

export async function runDashboardAction(body: unknown, user: string): Promise<ActionResult> {
    if (typeof body !== 'object' || body === null) return { ok: false, message: 'Invalid request.' };
    const input = body as Record<string, unknown>;
    const name = cleanName(input.name);
    const invalidName = { ok: false, message: 'Names use 1–32 letters, numbers or underscores.' };

    switch (input.action) {
        case 'add':
        case 'edit': {
            if (!name) return invalidName;
            const response = cleanResponse(input.response);
            if (!response) return { ok: false, message: 'Enter a response.' };
            return runChatCommand(`!${input.action}command ${name} ${response}`, user);
        }
        case 'delete':
            if (!name) return invalidName;
            return runChatCommand(`!deletecommand ${name}`, user);
        case 'addalias': {
            const alias = cleanName(input.alias);
            if (!alias || !name) return invalidName;
            return runChatCommand(`!addalias ${alias} ${name}`, user);
        }
        case 'deletealias': {
            const alias = cleanName(input.alias);
            if (!alias) return invalidName;
            return runChatCommand(`!deletealias ${alias}`, user);
        }
        case 'enable':
        case 'disable': {
            if (!name) return invalidName;
            const command = await getCommand(name);
            if (!command || command.name !== name) return { ok: false, message: `!${name} does not exist.` };
            const enabled = input.action === 'enable';
            await setCommandEnabled(name, enabled);
            return { ok: true, message: `${enabled ? 'Enabled' : 'Disabled'} !${name}.` };
        }
        default:
            return { ok: false, message: 'Unknown action.' };
    }
}
