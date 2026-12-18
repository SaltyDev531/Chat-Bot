import type { ApiClient } from '@twurple/api';
import { deleteModeratedMessage } from './deleteMessage.ts';
import { recordModAction } from '../../command-storage/database/modActionStore.ts';

type WordRule = { id: string; terms: readonly string[] } & (
    | { action: 'delete' }
    | { action: 'timeout'; seconds: number }
    | { action: 'ban' }
);

const WORD_RULES: readonly WordRule[] = [
    // Delete only: common spam pitches.
    {
        id: 'spam-pitch',
        terms: [
            'buy followers',
            'buy viewers',
            'cheap followers',
            'free followers and viewers',
        ],
        action: 'delete',
    },

    // Delete only: insults that can also be friendly banter.
    {
        id: 'mild-insults',
        terms: [
            'idiot',
            'moron',
            'dumbass',
            'shut up idiot',
        ],
        action: 'delete',
    },

    // Optional: uncomment for a family-friendly channel.
    // {
    //     id: 'profanity',
    //     terms: ['fuck', 'fucking', 'shit', 'bullshit', 'asshole'],
    //     action: 'delete',
    // },

    // 60 seconds: more clearly directed personal attacks.
    {
        id: 'direct-harassment',
        terms: [
            'nobody wants you here',
            'you are a waste of space',
            'you are a worthless piece of shit',
        ],
        action: 'timeout',
        seconds: 60,
    },

    // 5 minutes: explicit abuse. Check preview logs before enabling.
    {
        id: 'severe-abuse',
        terms: [
            'go kill yourself',
            'go kys',
            'i hope you die in real life',
        ],
        action: 'timeout',
        seconds: 300,
    },
];

const MAX_TIMEOUT_SECONDS = 1_209_600;

function normalize(text: string): string {
    return text.normalize('NFKC').toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const rules = WORD_RULES.map((rule) => {
    const terms = rule.terms.map(normalize);
    if (!terms.length || terms.some((term) => !term)) {
        throw new Error(`Word rule ${rule.id} must contain nonempty terms.`);
    }
    if (rule.action === 'timeout' && (
        !Number.isInteger(rule.seconds) || rule.seconds < 1 ||
        rule.seconds > MAX_TIMEOUT_SECONDS
    )) {
        throw new Error(`Invalid timeout duration for word rule ${rule.id}.`);
    }
    const priority = rule.action === 'ban' ? MAX_TIMEOUT_SECONDS + 1 :
        rule.action === 'timeout' ? rule.seconds : 0;
    return { rule, terms, priority };
}).sort((a, b) => b.priority - a.priority);

export function findWordRule(message: string): WordRule | undefined {
    if (!rules.length) return;
    const text = ` ${normalize(message)} `;
    return rules.find(({ terms }) =>
        terms.some((term) => text.includes(` ${term} `)),
    )?.rule;
}

const recent = new Set<string>();

interface WordViolation {
    apiClient: ApiClient;
    botUserId: string;
    broadcasterId: string | null;
    viewerId: string;
    messageId: string;
    username: string;
    messageText: string;
    rule: WordRule;
}

// true means the message must not proceed to links or commands.
export async function handleWordViolation({
    apiClient, botUserId, broadcasterId, viewerId, messageId, username, messageText, rule,
}: WordViolation): Promise<boolean> {
    const mode = process.env.TWITCH_WORD_MODERATION_MODE;
    const label = `${username} (word rule: ${rule.id})`;
    const action = rule.action === 'timeout' ? `timeout ${rule.seconds}s` : rule.action;

    if (mode !== 'enforce' && mode !== 'enforce-with-bans') {
        console.log(`[WORD PREVIEW] ${label}: would apply ${action}.`);
        return false;
    }

    if (!broadcasterId || !botUserId || !viewerId || !messageId ||
        viewerId === broadcasterId || viewerId === botUserId) {
        console.warn(`[WORD MOD] Skipped ${label}: missing IDs or protected account.`);
        return true;
    }

    const key = `${broadcasterId}:${messageId}`;
    if (recent.has(key)) return true;
    recent.add(key);
    if (recent.size > 1_000) {
        const oldest = recent.values().next().value;
        if (oldest !== undefined) recent.delete(oldest);
    }

    let deleted = false;
    try {
        await deleteModeratedMessage({ apiClient, botUserId, broadcasterId, messageId });
        deleted = true;
        console.log(`[WORD MOD] Deleted message from ${label}.`);
    } catch (error: unknown) {
        console.error(`[WORD MOD] Deletion failed for ${label}:`, error);
    }
    await recordModAction({
        broadcasterId, viewerId, viewerName: username, type: 'word_delete', detail: rule.id, messageText, succeeded: deleted,
    });

    if (rule.action === 'delete') return true;
    if (rule.action === 'ban' && mode !== 'enforce-with-bans') {
        console.log(`[WORD MOD] Ban skipped for ${label}: automatic bans are disabled.`);
        return true;
    }

    let applied = false;
    try {
        await apiClient.asUser(botUserId, async (ctx) => {
            await ctx.moderation.banUser(broadcasterId, {
                user: viewerId,
                reason: `Chat word rule: ${rule.id}`,
                ...(rule.action === 'timeout' ? { duration: rule.seconds } : {}),
            });
        });
        applied = true;
        console.log(`[WORD MOD] Applied ${action} to ${label}.`);
    } catch (error: unknown) {
        console.error(`[WORD MOD] Could not apply ${action} to ${label}:`, error);
    }
    await recordModAction({
        broadcasterId,
        viewerId,
        viewerName: username,
        type: rule.action === 'timeout' ? 'word_timeout' : 'word_ban',
        detail: rule.id,
        messageText,
        ...(rule.action === 'timeout' ? { timeoutSeconds: rule.seconds } : {}),
        succeeded: applied,
    });

    return true;
}