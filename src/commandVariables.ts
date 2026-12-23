// {user} and {target} in saved command responses.

import { findWordRule } from './moderation/wordModeration.ts';

// The bot repeats the target out loud, so only accept something that looks like a name:
// no spaces, dots or slashes, which keeps links and chat commands out.
const NAME = /^[\p{L}\p{N}_-]{1,30}$/u;

export function fillVariables(response: string, username: string, args: string): string {
    const user = username.replace(/^@/, '');
    const first = args.split(/\s+/)[0]!.replace(/^@/, '');
    // Without a usable name after the command, the target is whoever typed it.
    const target = NAME.test(first) && !findWordRule(first) ? first : user;
    // One pass, so text inside a name is never treated as another variable.
    return response.replace(/\{(user|target)\}/gi, (_, name: string) => (name.toLowerCase() === 'user' ? user : target));
}
