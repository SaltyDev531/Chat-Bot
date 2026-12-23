import 'dotenv/config'
import { ChatClient } from '@twurple/chat';
import { RefreshingAuthProvider, type AccessToken } from '@twurple/auth';
import { handleCommand } from './commandHandler.ts';
import { sendAlert } from './alerts.ts';
import { recordStreamCommandUse, type SavedCommandUse } from './commandUsage.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path'
import {
    loadTwitchToken,
    saveTwitchToken,
} from '../command-storage/database/commandStore.ts'
import { checkModeration } from './moderation/checkModeration.ts'
import {
    grantPermit,
    PERMIT_SECONDS,
} from './moderation/permits.ts'
import { deleteModeratedMessage } from './moderation/deleteMessage.ts';
import { ApiClient } from '@twurple/api';
import { getActiveStreamSession, watchStreamStatus } from './moderation/streamSession.ts';
import {
    recordLinkInfraction,
    markLinkInfractionDeletion,
} from './moderation/moderationStore.ts';
import { getLinkTimeoutSeconds } from './moderation/linkPenalty.ts';
import { findWordRule, handleWordViolation } from './moderation/wordModeration.ts';
import { extractDomains } from './moderation/linkFilter.ts';
import { TwitchRegulars } from './moderation/regulars.ts';
import { loadChannelConfig, loadRegularsConfig } from './config.ts';
import { fillUser, watchSettings } from './botSettings.ts';
import { cleanNote, saveBookmark } from '../command-storage/database/bookmarkStore.ts';
import { recordModAction } from '../command-storage/database/modActionStore.ts';


function requireEnv(name: string): string {
    const value = process.env[name]?.trim();

    if (!value) {
        throw new Error(`Missing environment variable: ${name}`);
    }

    return value;
}

const clientId = requireEnv('TWITCH_CLIENT_ID');
const clientSecret = requireEnv('TWITCH_CLIENT_SECRET');

const botUsername = requireEnv('TWITCH_BOT_USERNAME').toLowerCase();
const { channelLogin } = loadChannelConfig(process.env);
// Auto-posts and chat messages can be changed from the dashboard while the bot runs.
const settings = await watchSettings();
const regularsEnabled = process.env.TWITCH_REGULARS_ENABLED === 'true';

const tokenFile = path.resolve('.private', 'twitch-tokens.json');

async function loadTokenData(): Promise<AccessToken> {
    // PostgreSQL is the primary token store.
    const savedToken = await loadTwitchToken(clientId, botUsername);

    if (savedToken) {
        console.log('Loaded Twitch credentials from PostgreSQL.');
        return savedToken;
    }

    // One-time migration from your existing JSON file.
    try {
        const contents = await readFile(tokenFile, 'utf8');

        console.log('Loading existing JSON credentials for migration.');

        return JSON.parse(contents) as AccessToken;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
    }

    // Retain support for existing installs that use explicit token settings.
    if (!process.env.TWITCH_OAUTH_TOKEN?.trim() || !process.env.TWITCH_REFRESH_TOKEN?.trim()) {
        throw new Error('No saved Twitch credentials for this bot. Run pnpm twitch:authorize first.');
    }
    console.log('Loading legacy Twitch credentials from .env.');

    return {
        accessToken: requireEnv('TWITCH_OAUTH_TOKEN')
            .replace(/^oauth:/i, ''),
        refreshToken: requireEnv('TWITCH_REFRESH_TOKEN'),
        expiresIn: 0,
        obtainmentTimestamp: 0,
        scope: [],
    };
}

const authProvider = new RefreshingAuthProvider({
    clientId,
    clientSecret,
});

// Queue saves so writes finish in the order they were requested.
let pendingTokenSave: Promise<void> = Promise.resolve();

function persistToken(
    userId: string,
    tokenData: AccessToken,
): Promise<void> {
    // Capture the token data now, rather than keeping a mutable reference.
    const snapshot = JSON.parse(
        JSON.stringify(tokenData),
    ) as AccessToken;

    pendingTokenSave = pendingTokenSave.then(() =>
        saveTwitchToken(
            clientId,
            botUsername,
            userId,
            snapshot,
        ),
    );

    return pendingTokenSave;
}

authProvider.onRefresh((userId, newTokenData) => {
    void persistToken(userId, newTokenData)
        .then(() => {
            console.log('Refreshed Twitch credentials saved to PostgreSQL.');
        })
        .catch(() => {
            console.error(
                'Could not save refreshed Twitch credentials. Stopping the bot.',
            );

            process.exit(1);
        });
});

authProvider.onRefreshFailure((_userId, _error) => {
    console.error(
        'Twitch token refresh failed. Check connectivity and authorization.',
    );
});

const tokenData = await loadTokenData();

const botUserId = await authProvider.addUserForToken(
    tokenData,
    ['chat'],
);
// UNCOMMENT IF YOU NEED TO ONLY VERIFY SCOPES 
/*console.log(
    'Bot authorization:',
    {
        botUserId,
        scopes: authProvider.getCurrentScopesForUser(botUserId),
    }
)*/

// Save the current token even if registration did not refresh it.
const currentToken = await authProvider.getAccessTokenForUser(botUserId);

if (!currentToken) {
    throw new Error('No Twitch access token is available for the bot.');
}
if (regularsEnabled && !currentToken.scope.includes('moderator:read:followers')) {
    console.warn('[REGULAR] Automatic qualification needs moderator:read:followers. Run pnpm twitch:authorize and restart the bot.');
}
// UNCOMMENT IF YOU NEED TO DEBUG/VALIDATE YOUR AUTHORIZATION AND SCOPES
/*const validationResponse = await fetch(
    'https://id.twitch.tv/oauth2/validate',
    {
        headers: {
            Authorization: `OAuth ${currentToken.accessToken}`,
        },
    },
);

if (!validationResponse.ok) {
    throw new Error(
        `Twitch token validation failed: ${validationResponse.status}`,
    );
}

const validation = await validationResponse.json() as {
    login?: string;
    user_id?: string;
    client_id: string;
    scopes: string[];
};

console.log('Loaded Twitch Authorization:', {
    login: validation.login,
    userId: validation.user_id,
    clientIdMatches: validation.client_id === clientId,
    scopes: validation.scopes,
});
*/
await persistToken(botUserId, currentToken);

console.log('Twitch credentials are stored in PostgreSQL.');

const apiClient = new ApiClient({
    authProvider,
})

const recentWelcomes = new Set<string>();
const regulars = regularsEnabled
    ? new TwitchRegulars(apiClient, botUserId, loadRegularsConfig(process.env))
    : undefined;

type AutoState = {
    lines: number[];
    lastPostedAt: number;
    sending: boolean;
    nextIndex: number;
};

const autoByChannel = new Map<string, AutoState>();

const client = new ChatClient({
    authProvider,
    channels: [channelLogin],
    rejoinChannelsOnReconnect: true,
});

client.onMessage((channel, username, message, msg) => {
    if (username.toLowerCase() === botUsername) return;

    async function respond(): Promise<void> {
        const canManageCommands =
            msg.userInfo.isBroadcaster || msg.userInfo.isMod;

        const fromAnotherChannel =
            msg.sourceChannelId && msg.sourceChannelId !== msg.channelId;
        const wordRule = canManageCommands || fromAnotherChannel
            ? undefined
            : findWordRule(message);

        if (wordRule) {
            if (await handleWordViolation({
                apiClient,
                botUserId,
                broadcasterId: msg.channelId,
                viewerId: msg.userInfo.userId,
                messageId: msg.id,
                username,
                messageText: message,
                rule: wordRule,
            })) return;
        } else {
            console.log(`${msg.userInfo.displayName || username}: ${message}`);
        }
        
        const bookmarkMatch = /^!bookmark(?:\s+([\s\S]*))?$/i.exec(message.trim());

        if (bookmarkMatch) {
            if (!canManageCommands || fromAnotherChannel || !msg.channelId) return;

            const who = msg.userInfo.displayName || username;
            const note = cleanNote(bookmarkMatch[1] ?? '') || `Bookmarked by ${who}`;

            // Which stream is this? Used to group bookmarks and work out the time.
            let stream = null;
            let streamLookupFailed = false;
            try {
                stream = await apiClient.streams.getStreamByUserId(msg.channelId);
            } catch (error: unknown) {
                streamLookupFailed = true;
                console.error('[BOOKMARK] Could not look up the stream:', error);
            }

            if (!stream && !streamLookupFailed) {
                await client.say(channel, 'You\'re not live, so there is nothing to bookmark.');
                return;
            }

            let marker = null;
            try {
                // Run as the bot account; Twitch accepts it when the bot is an editor of the channel.
                const markerChannelId = msg.channelId;
                marker = await apiClient.asUser(botUserId, ctx =>
                    ctx.streams.createStreamMarker(markerChannelId, note),
                );
            } catch (error: unknown) {
                console.error('[BOOKMARK] Could not create the Twitch marker:', error);
            }

            // Twitch's own position when it made the marker; otherwise time since the stream started.
            const positionSeconds = marker
                ? marker.positionInSeconds
                : stream ? Math.floor((Date.now() - stream.startDate.getTime()) / 1000) : null;

            try {
                await saveBookmark({
                    broadcasterId: msg.channelId,
                    twitchStreamId: stream?.id ?? null,
                    streamTitle: stream?.title ?? null,
                    streamGame: stream?.gameName ?? null,
                    streamStartedAt: stream?.startDate ?? null,
                    note,
                    createdById: msg.userInfo.userId || null,
                    createdByName: who,
                    positionSeconds,
                    twitchMarkerId: marker?.id ?? null,
                    markerCreated: marker !== null,
                });
            } catch (error: unknown) {
                console.error('[BOOKMARK] Could not save the bookmark:', error);
                await client.say(
                    channel,
                    marker
                        ? 'Twitch marker created, but the bookmark could not be saved to the database.'
                        : 'Could not create a marker or save the bookmark.',
                );
                return;
            }

            await client.say(
                channel,
                marker
                    ? `Bookmarked: ${note}`
                    : `Saved to the dashboard, but Twitch would not create a VOD marker: ${note}`,
            );
            return;
        }

        const linkAccessCommand =
            /^!(permit|regular|unregular)(?:\s+([\s\S]*))?$/i.exec(message.trim());

        if (linkAccessCommand) {
            if (!canManageCommands) return;

            const action = linkAccessCommand[1]!.toLowerCase();
            const isRegularCommand = action !== 'permit';
            if (isRegularCommand && fromAnotherChannel) return;
            if (isRegularCommand && (!regulars || !msg.channelId)) {
                await client.say(channel, 'Regular link permissions are not enabled here.');
                return;
            }

            const args = linkAccessCommand[2]?.trim() ?? '';
            const targetMatch = /^@?([a-z0-9_]{1,25})$/i.exec(args);

            if (!targetMatch) {
                await client.say(channel, `Usage: !${action} username`);
                return;
            }

            const targetLogin = targetMatch[1].toLowerCase();
            let target;

            try {
                target = await apiClient.users.getUserByName(targetLogin);
            } catch (error: unknown) {
                console.error(`[MOD] Could not look up !${action} target:`, error);
                await client.say(channel, 'Could not verify that Twitch account. No permissions were changed.');
                return;
            }

            if (!target) {
                await client.say(channel, `Twitch login "${targetLogin}" was not found. Use the viewer's actual username.`);
                return;
            }

            if (isRegularCommand) {
                if (!regulars || !msg.channelId) return;
                const granting = action === 'regular';
                try {
                    if (granting) {
                        await regulars.grantManually(msg.channelId, target.id);
                    } else {
                        await regulars.revoke(msg.channelId, target.id);
                    }
                } catch (error: unknown) {
                    console.error(`[REGULAR] Could not apply !${action}:`, error);
                    await client.say(channel, 'Could not update Regular link access. Try again.');
                    return;
                }
                await client.say(
                    channel,
                    granting
                        ? `Permanent Regular link access granted to @${target.name}.`
                        : `Regular link access revoked for @${target.name}. Automatic re-grant is blocked.`,
                );
                return;
            }

            grantPermit(channel, target.id);
            console.log(`[MOD] Granted link permit to ${target.name} in ${channel}.`);

            await client.say(
                channel,
                `@${target.name}, you have ${PERMIT_SECONDS} seconds to post your link.`,
            );

            return;
        }

        const moderation = checkModeration(message, {
            channel,
            username,
            userId: msg.userInfo.userId,
            isBroadcaster: msg.userInfo.isBroadcaster,
            isMod: msg.userInfo.isMod,
        });

        let regularLinkAllowed = false;
        if (regulars && !fromAnotherChannel && !wordRule && msg.channelId && msg.userInfo.userId) {
            if (!moderation.allowed) {
                try {
                    regularLinkAllowed = await regulars.canPostLink(msg.channelId, msg.userInfo.userId);
                } catch (error: unknown) {
                    // Errors must not grant a bypass or interrupt normal moderation.
                    console.error('[REGULAR] Could not check link permission:', error);
                }
            } else if (
                !canManageCommands &&
                message.trim() &&
                !message.trimStart().startsWith('!') &&
                extractDomains(message).length === 0
            ) {
                void regulars.observeChat(msg.channelId, msg.userInfo.userId, msg.date)
                    .catch((error: unknown) => {
                        console.error('[REGULAR] Could not record participation:', error);
                    });
            }
        }

        if (!moderation.allowed && !regularLinkAllowed) {
    let broadcasterId: string;

    try {
        const broadcaster =
            await apiClient.users.getUserByName(
                channel.replace(/^#/, ''),
            );

        if (!broadcaster) {
            throw new Error(
                `Could not resolve broadcaster for ${channel}.`,
            );
        }

        broadcasterId = broadcaster.id;
    } catch (error: unknown) {
        console.error(
            `[MOD] Could not resolve channel ${channel}:`,
            error,
        );

        return;
    }

    let infractionId: string | undefined;
    let infractionCount: number | undefined;

    // Tracking failure must not prevent message deletion.
    try {
        const session = await getActiveStreamSession({
            apiClient,
            broadcasterId,
        });

        if (session) {
            const result = await recordLinkInfraction({
                sessionId: session.sessionId,
                broadcasterId,
                viewerId: msg.userInfo.userId,
                messageId: msg.id,
            });

            if (result.status === 'duplicate') {
                console.log(
                    `[MOD] Skipping duplicate message ${msg.id}.`,
                );

                return;
            }

            if (result.status === 'recorded') {
                infractionId = result.infractionId;
                infractionCount = result.count;

                console.log(
                    `[MOD] ${username}: link infraction ` +
                    `#${infractionCount} this stream.`,
                );
            } else {
                console.log(
                    '[MOD] Session became inactive; ' +
                    'deleting without adding a strike.',
                );
            }
        } else {
            console.log(
                '[MOD] Channel is offline; ' +
                'deleting without adding a strike.',
            );
        }
    } catch (trackingError: unknown) {
        console.error(
            '[MOD] Infraction tracking failed; ' +
            'continuing with deletion only:',
            trackingError,
        );
    }

    // Keep deletion separate from tracking and chat feedback.
    let deleted = false;

    try {
        await deleteModeratedMessage({
            apiClient,
            botUserId,
            broadcasterId,
            messageId: msg.id,
        });

        deleted = true;

        console.log(
            `[MOD] Deleted message from ${username} ` +
            `in ${channel}. Reason: ${moderation.reason}. ` +
            `Domains: ${moderation.domains.join(', ')}`,
        );
    } catch (deletionError: unknown) {
        console.error(
            `[MOD] Failed to delete message from ${username} ` +
            `in ${channel}:`,
            deletionError,
        );
    }

    // Keep a record of the removed message for the dashboard's Mod actions list.
    await recordModAction({
        broadcasterId,
        viewerId: msg.userInfo.userId || 'unknown',
        viewerName: username,
        type: 'link_delete',
        detail: moderation.domains.join(', ') || moderation.reason,
        messageText: message,
        succeeded: deleted,
    });

    // A database update failure must not be reported
    // as a failed Twitch deletion.
    if (infractionId) {
        try {
            await markLinkInfractionDeletion(
                infractionId,
                deleted ? 'succeeded' : 'failed',
            );
        } catch (storageError: unknown) {
            console.error(
                '[MOD] Could not save deletion outcome for ' +
                `infraction ${infractionId}:`,
                storageError,
            );
        }
    }

    // Escalating timeouts for repeat link posters. TWITCH_LINK_TIMEOUT_MODE=enforce turns them on;
    // anything else only logs what would happen.
    if (infractionCount !== undefined) {
        const timeoutSeconds =
            getLinkTimeoutSeconds(infractionCount);

        if (timeoutSeconds === 0) {
            console.log(
                '[MOD] First link infraction: ' +
                'no timeout.',
            );
        } else if (process.env.TWITCH_LINK_TIMEOUT_MODE?.trim() !== 'enforce') {
            console.log(
                `[MOD PREVIEW] Would time out ${username} ` +
                `for ${timeoutSeconds} seconds after link ` +
                `infraction #${infractionCount}. ` +
                'Set TWITCH_LINK_TIMEOUT_MODE=enforce to apply it.',
            );
        } else if (
            !msg.userInfo.userId ||
            msg.userInfo.userId === broadcasterId ||
            msg.userInfo.userId === botUserId
        ) {
            console.warn(
                `[MOD] Skipped timeout for ${username}: protected account.`,
            );
        } else {
            let timedOut = false;

            try {
                await apiClient.asUser(botUserId, async (ctx) => {
                    await ctx.moderation.banUser(broadcasterId, {
                        user: msg.userInfo.userId,
                        reason: `Link infraction #${infractionCount}`,
                        duration: timeoutSeconds,
                    });
                });

                timedOut = true;

                console.log(
                    `[MOD] Timed out ${username} for ${timeoutSeconds} ` +
                    `seconds after link infraction #${infractionCount}.`,
                );
            } catch (timeoutError: unknown) {
                console.error(
                    `[MOD] Could not time out ${username}:`,
                    timeoutError,
                );
            }

            // Record it for the dashboard's Mod actions bar and list.
            await recordModAction({
                broadcasterId,
                viewerId: msg.userInfo.userId,
                viewerName: username,
                type: 'link_timeout',
                detail: `Link infraction #${infractionCount}`,
                messageText: message,
                timeoutSeconds,
                succeeded: timedOut,
            });
        }
    }

    // Only say the message was removed if deletion succeeded.
    if (deleted) {
        try {
            await client.say(
                channel,
                fillUser(settings().linkWarningText, username),
            );
        } catch (warningError: unknown) {
            console.error(
                '[MOD] Message deleted, but the chat warning failed:',
                warningError,
            );
        }
    }

    // Rejected messages must not execute saved commands.
    return;
}
        if (
            msg.isFirst && !fromAnotherChannel && !wordRule &&
            settings().welcomeEnabled
        ) {
            const viewerId = msg.userInfo.userId;
            const key = `${msg.channelId ?? channel}:${viewerId}`;

            if (viewerId && !recentWelcomes.has(key)) {
                recentWelcomes.add(key);
                if (recentWelcomes.size > 1_000) {
                    const oldest = recentWelcomes.values().next().value;
                    if (oldest !== undefined) recentWelcomes.delete(oldest);
                }

                try {
                    await client.say(channel, fillUser(settings().welcomeText, username));
                } catch (error: unknown) {
                    recentWelcomes.delete(key);
                    console.error('[WELCOME] Could not send first-chat welcome:', error);
                }
            }
        }

        const channelKey = channel.toLowerCase().replace(/^#/, '');
        let auto = autoByChannel.get(channelKey);

        if (!auto) {
            auto = { lines: [], lastPostedAt: -Infinity, sending: false, nextIndex: 0, };
            autoByChannel.set(channelKey, auto);
        }

        const { autoCommands, autoMinLines, autoWindowSeconds, autoCooldownSeconds } = settings();
        const autoWindowMs = autoWindowSeconds * 1000;
        const autoCooldownMs = autoCooldownSeconds * 1000;

        // Regular chat can trigger the timer; !commands use the manual path.
        if (!message.trimStart().startsWith('!')) {
            if (!autoCommands.length || fromAnotherChannel || wordRule || auto.sending) return;

            const now = performance.now();
            auto.lines = auto.lines.filter(lineAt => now - lineAt <= autoWindowMs);
            auto.lines.push(now);
            while (auto.lines.length > autoMinLines) auto.lines.shift();

            if (
                auto.lines.length < autoMinLines ||
                now - auto.lastPostedAt < autoCooldownMs
            ) return;

            auto.sending = true;
            try {
                const startIndex = auto.nextIndex;
                for (let offset = 0; offset < autoCommands.length; offset++) {
                    const index = (startIndex + offset) % autoCommands.length;
                    const name = autoCommands[index]!;
                    const reply = await handleCommand(`!${name}`, botUsername, {
                        canManageCommands: false,
                        platform: 'twitch',
                        channel,
                    });

                    // A manual reply may have gone out during the lookup.
                    if (performance.now() - auto.lastPostedAt < autoCooldownMs) break;
                    if (reply === undefined) continue;

                    await client.say(channel, reply);
                    auto.lastPostedAt = performance.now();
                    auto.lines = [];
                    auto.nextIndex = (index + 1) % autoCommands.length;
                    break;
                }
            } finally {
                auto.sending = false;
            }
            return;
        }

        const usage: { saved?: SavedCommandUse } = {};
        const response = await handleCommand(message, username, {
            canManageCommands,
            platform: 'twitch',
            channel,
            onSavedReply: (use) => { usage.saved = use; },
        });

        if (response === undefined) return;

        await client.say(channel, response);

        // The saved name is the same whether invoked directly or by alias.
        const savedName = usage.saved?.commandName;
        const manualIndex = savedName === undefined ? -1 : autoCommands.indexOf(savedName);
        if (manualIndex !== -1) {
            auto.lastPostedAt = performance.now();
            auto.lines = [];
            auto.nextIndex = (manualIndex + 1) % autoCommands.length;
        }

if (usage.saved && msg.channelId && msg.id) {
    try {
        const broadcasterId = msg.channelId;
        const stream = await apiClient.streams.getStreamByUserId(broadcasterId);

        // Don't attribute an older chat message to a newly started stream.
        if (stream && msg.date.getTime() >= stream.startDate.getTime()) {
            await recordStreamCommandUse(
                broadcasterId,
                stream.id,
                msg.id,
                usage.saved,
            );
        }
    } catch (error: unknown) {
        console.error('[COMMAND STATS] Could not record saved-command reply:', error);
    }
}
    }

    void respond().catch((error: unknown) => {
        console.error(
            'Failed to process command or send response:',
            error,
        );
    });
});

// Short drops reconnect on their own, so only report ones that last.
const CHAT_ALERT_AFTER_MS = 2 * 60_000;
let chatDownSince: number | undefined;
let chatDownTimer: NodeJS.Timeout | undefined;
let lastAuthAlert = 0;

client.onAuthenticationFailure((text) => {
    console.error('Twitch authentication failed:', text);
    // Retries repeat this, so report it at most once an hour.
    if (Date.now() - lastAuthAlert < 60 * 60_000) return;
    lastAuthAlert = Date.now();
    void sendAlert('Twitch rejected the bot login. You may need to run `pnpm twitch:authorize` again.');
});

client.onDisconnect((manually) => {
    if (manually || chatDownSince !== undefined) return;
    chatDownSince = Date.now();
    chatDownTimer = setTimeout(() => {
        void sendAlert('The Twitch bot has been disconnected from chat for 2 minutes.');
    }, CHAT_ALERT_AFTER_MS);
});

client.onConnect(() => {
    console.log('Connected to Twitch chat');
    if (chatDownSince === undefined) return;
    clearTimeout(chatDownTimer);
    const downMs = Date.now() - chatDownSince;
    chatDownSince = undefined;
    // Sent even if the first message couldn't get out, for example when the internet was down.
    if (downMs >= CHAT_ALERT_AFTER_MS) {
        void sendAlert(`The Twitch bot is back in chat after about ${Math.round(downMs / 60_000)} minutes.`);
    }
});

client.onMessageFailed((channel, reason) => {
    console.error(`Message rejected in ${channel}: ${reason}`);
});

client.connect();
watchStreamStatus(apiClient, channelLogin);
