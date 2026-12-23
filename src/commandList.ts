// !commands: the enabled saved commands, built from the database so it never goes out of date.

import { listEnabledCommandNames } from '../command-storage/database/commandStore.ts';
import { scheduleReply } from './scheduleCommand.ts';

// Twitch splits long replies into extra messages by itself; YouTube would cut them off.
const YOUTUBE_LIMIT = 200;

export function formatCommandList(names: string[], limit = Infinity): string {
    if (!names.length) return 'There are no commands yet.';
    const build = (shown: number) => {
        const more = names.length - shown;
        return `Commands: ${names.slice(0, shown).map(name => `!${name}`).join(' ')}${more ? ` and ${more} more` : ''}`;
    };
    let shown = names.length;
    while (shown > 1 && build(shown).length > limit) shown--;
    return build(shown);
}

export async function commandListReply(platform: 'twitch' | 'youtube'): Promise<string> {
    const names = new Set((await listEnabledCommandNames()).filter(name => name !== 'commands'));
    // !schedule also works without a saved command once a stream is scheduled.
    if (await scheduleReply()) names.add('schedule');
    return formatCommandList([...names].sort(), platform === 'youtube' ? YOUTUBE_LIMIT : undefined);
}
