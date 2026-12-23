import { tryUseCommand } from './commandCooldowns.ts';
import { fillVariables } from './commandVariables.ts';
import { scheduleReply } from './scheduleCommand.ts';
import { commandListReply } from './commandList.ts';
import type { SavedCommandUse } from './commandUsage.ts';
import { isReservedCommand, managementCommands } from './commandNames.ts';

import {
    addAlias,
    addCommand,
    deleteAlias,
    deleteCommand,
    editCommand,
    getAliasTarget,
    getCommand,
} from '../command-storage/database/commandStore.ts';

interface CommandContext {
    canManageCommands: boolean;
    platform: 'twitch' | 'youtube';
    channel: string;
    onSavedReply?: (use: SavedCommandUse) => void;
}

function usage(command: string): string {
    return command === 'deletecommand'
        ? 'Usage: !deletecommand name'
        : `Usage: !${command} name response`;
}

const DEFAULT_COOLDOWN_SECONDS = 10
// Longer, because the list can take more than one message.
const COMMAND_LIST_COOLDOWN_SECONDS = 30

export async function handleCommand(
    message: string,
    username: string,
    context: CommandContext,
): Promise<string | undefined> {
    const match = /^!([a-z0-9_]+)(?:\s+([\s\S]*))?$/i.exec(
        message.trim(),
    );

    if (!match) return;

    const commandName = match[1]!.toLowerCase();
    const args = match[2]?.trim() ?? '';

    // Normal saved commands are available to everyone.
    if (!managementCommands.has(commandName)) {
        if (isReservedCommand(commandName)) return;

        if (commandName === 'commands') {
            const allowed = context.canManageCommands ||
                tryUseCommand(context.platform, context.channel, commandName, COMMAND_LIST_COOLDOWN_SECONDS);
            return allowed ? commandListReply(context.platform) : undefined;
        }

        // A saved schedule answers !schedule; without one, a saved command of that name still works.
        if (commandName === 'schedule') {
            const reply = await scheduleReply();
            if (reply) {
                const allowed = context.canManageCommands ||
                    tryUseCommand(context.platform, context.channel, commandName, DEFAULT_COOLDOWN_SECONDS);
                return allowed ? reply : undefined;
            }
        }

        const command = await getCommand(commandName);

        if (!command || !command.enabled) {
            return;
        }

        if (
            !context.canManageCommands &&
            !tryUseCommand(
                context.platform,
                context.channel,
                command.name,
                DEFAULT_COOLDOWN_SECONDS,
            )
        ) {
            return;
        }
        context.onSavedReply?.({ commandName: command.name, invokedAs: commandName });
        return fillVariables(command.response, username, args);
    }

    // Fail closed: management requires explicit permission.
    if (!context.canManageCommands) return;


    if (commandName === 'addalias') {
        const aliasMatch =
         /^!?([a-z0-9_]{1,32})\s+!?([a-z0-9_]{1,32})$/i.exec(args);

        if (!aliasMatch) {
            return 'Usage: !addalias alias existingCommand';
        }

        const alias = aliasMatch[1]!.toLowerCase();
        const targetName = aliasMatch[2]!.toLowerCase();

        if (isReservedCommand(alias)) {
            return `!${alias} is reserved.`;
        }
        if (isReservedCommand(targetName)) {
            return `!${targetName} is a built-in command and cannot be aliased.`;
        }

        if (alias === targetName) {
            return 'An alias must have a different name from its command.';
        }

        if (await getCommand(alias)) {
            return `!${alias} is already a command or alias.`;
        }

        const target = await getCommand(targetName);

        if (!target || target.name !== targetName) {
            return 'The target must be an existing primary command name.'
        }

        const added = await addAlias(alias, targetName);

        return added
            ? `Added !${alias} -> !${targetName}.`
            : `!${alias} already exists as an alias.`
    }

    if (commandName === 'deletealias') {
        const aliasMatch = /^!?([a-z0-9_]{1,32})$/i.exec(args);

    if (!aliasMatch) {
        return 'Usage: !deletealias alias';
    }

    const alias = aliasMatch[1]!.toLowerCase();
    const deleted = await deleteAlias(alias);

    return deleted
        ? `Deleted alias !${alias}.`
        : `!${alias} is not a saved alias.`;
    }

    const argumentMatch = /^!?([a-z0-9_]{1,32})(?:\s+([\s\S]+))?$/i.exec(
        args,
    );

    if (!argumentMatch) {
        return `${usage(commandName)}. Names must use 1–32 letters, numbers, or underscores.`;
    }

    const name = argumentMatch[1]!.toLowerCase();
    const response = argumentMatch[2]?.trim();

    if (commandName !== 'deletecommand' && isReservedCommand(name)) {
        return `!${name} is reserved by the bot.`;
    }

    if (commandName === 'deletecommand') {
        if (response) {
            return usage(commandName);
        }

        const deleted = await deleteCommand(name);

        return deleted
            ? `Deleted !${name}.`
            : `!${name} does not exist.`;
    }

    if (!response) {
        return usage(commandName);
    }

    if (response.length > 400) {
        return 'Command responses must be 400 characters or fewer.';
    }

    if (commandName === 'addcommand') {
        if (await getAliasTarget(name)) {
            return `!${name} is already and alias. Delete the alias first`
        }
        const added = await addCommand(name, response);

        return added
            ? `Added !${name}.`
            : `!${name} already exists. Use !editcommand.`;
    }

    const edited = await editCommand(name, response);

    return edited
        ? `Updated !${name}.`
        : `!${name} does not exist. Use !addcommand.`;
}
