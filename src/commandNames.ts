export const managementCommands: ReadonlySet<string> = new Set([
    'addcommand',
    'editcommand',
    'deletecommand',
    'addalias',
    'deletealias',
]);

const moderationCommands: ReadonlySet<string> = new Set([
    'permit',
    'regular',
    'unregular',
    'bookmark',
]);

export function isReservedCommand(name: string): boolean {
    return managementCommands.has(name) || moderationCommands.has(name);
}
