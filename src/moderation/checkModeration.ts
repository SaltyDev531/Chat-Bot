import { extractDomains } from "./linkFilter.ts";
import { consumePermit } from "./permits.ts";

import type {
    ModerationContext,
    ModerationDecision,
} from './types.ts'

export function checkModeration(
    message: string,
    context: ModerationContext,
): ModerationDecision {
    if (context.isBroadcaster || context.isMod) {
        return { allowed: true };
    }

    const domains = extractDomains(message);

    if (domains.length === 0) {
        return { allowed: true };
    }

    if (consumePermit(context.channel, context.userId)) {
        console.log(
            `[MOD] used link permit for ${context.username} ` +
            `in ${context.channel}.`,
        );

        return { allowed: true };
    }

    return {
        allowed: false,
        reason: 'Link posted without moderator permission',
        domains,
    };
}