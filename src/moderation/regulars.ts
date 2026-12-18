import type { ApiClient } from '@twurple/api';
import { pool } from '../../command-storage/database/database.ts';

const LIVE_CACHE_MS = 10_000;
const FOLLOW_CACHE_MS = 5 * 60_000;
const PRUNE_INTERVAL_MS = 60 * 60_000;
const MAX_MEMOIZED_VIEWERS = 10_000;

type LiveStream = { id: string; startDate: Date };
type Cached<T> = { expiresAt: number; value: T };

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
    cache.delete(key);
    cache.set(key, value);
    if (cache.size > MAX_MEMOIZED_VIEWERS) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
}

export type RegularsConfig = { minStreams: number; windowMs: number; followDaysMs: number };

export class TwitchRegulars {
    private readonly live = new Map<string, Cached<Promise<LiveStream | null>>>();
    private readonly followDates = new Map<string, Cached<Date | null>>();
    private readonly seenStreams = new Map<string, number>();
    private readonly activity = new Map<string, Promise<void>>();
    private readonly nextPrune = new Map<string, number>();

    constructor(
        private readonly apiClient: ApiClient,
        private readonly botUserId: string,
        private readonly config: RegularsConfig,
    ) {}

    observeChat(broadcasterId: string, viewerId: string, sentAt: Date): Promise<void> {
        const key = JSON.stringify([broadcasterId, viewerId]);
        const pending = this.activity.get(key);
        if (pending) return pending;

        const work = this.recordParticipation(broadcasterId, viewerId, sentAt)
            .finally(() => { this.activity.delete(key); });
        this.activity.set(key, work);
        return work;
    }

    async canPostLink(broadcasterId: string, viewerId: string): Promise<boolean> {
        const pending = this.activity.get(JSON.stringify([broadcasterId, viewerId]));
        // A link immediately after normal chat should see that chat's check-in.
        // A failed check-in must not invalidate a persisted grant.
        if (pending) await pending.catch(() => undefined);
        return this.grantIfEligible(broadcasterId, viewerId);
    }

    async grantManually(broadcasterId: string, viewerId: string): Promise<void> {
        await pool.query(
            `
                INSERT INTO twitch_regulars (broadcaster_id, viewer_id, granted_at)
                VALUES ($1, $2, NOW())
                ON CONFLICT (broadcaster_id, viewer_id)
                DO UPDATE SET
                    granted_at = COALESCE(twitch_regulars.granted_at, EXCLUDED.granted_at),
                    revoked_at = NULL
            `,
            [broadcasterId, viewerId],
        );
    }

    async revoke(broadcasterId: string, viewerId: string): Promise<void> {
        await pool.query(
            `
                INSERT INTO twitch_regulars (broadcaster_id, viewer_id, revoked_at)
                VALUES ($1, $2, NOW())
                ON CONFLICT (broadcaster_id, viewer_id)
                DO UPDATE SET revoked_at = COALESCE(twitch_regulars.revoked_at, EXCLUDED.revoked_at)
            `,
            [broadcasterId, viewerId],
        );
    }

    private getLiveStream(broadcasterId: string): Promise<LiveStream | null> {
        const now = Date.now();
        const cached = this.live.get(broadcasterId);
        if (cached && now < cached.expiresAt) return cached.value;

        const value = this.apiClient.streams.getStreamByUserId(broadcasterId)
            .catch((error: unknown) => {
                if (this.live.get(broadcasterId)?.value === value) {
                    this.live.delete(broadcasterId);
                }
                throw error;
            });
        remember(this.live, broadcasterId, { expiresAt: now + LIVE_CACHE_MS, value });
        return value;
    }

    private async recordParticipation(
        broadcasterId: string,
        viewerId: string,
        sentAt: Date,
    ): Promise<void> {
        const stream = await this.getLiveStream(broadcasterId);
        if (!stream || !(sentAt.getTime() >= stream.startDate.getTime())) return;
        if (stream.startDate.getTime() < Date.now() - this.config.windowMs) return;

        const key = JSON.stringify([broadcasterId, viewerId, stream.id]);
        const now = Date.now();
        const recheckAt = this.seenStreams.get(key);
        if (recheckAt !== undefined && recheckAt > now) return;

        if (recheckAt === undefined) await pool.query(
            `
                INSERT INTO twitch_regular_participation (
                    broadcaster_id, viewer_id, twitch_stream_id, stream_started_at
                )
                SELECT $1, $2, $3, $4
                WHERE NOT EXISTS (
                    SELECT 1 FROM twitch_regulars WHERE broadcaster_id = $1 AND viewer_id = $2
                )
                ON CONFLICT (broadcaster_id, viewer_id, twitch_stream_id) DO NOTHING
            `,
            [broadcasterId, viewerId, stream.id, stream.startDate],
        );

        await this.grantIfEligible(broadcasterId, viewerId);
        remember(this.seenStreams, key, now + FOLLOW_CACHE_MS);
        await this.pruneOldParticipation(broadcasterId);
    }

    private async pruneOldParticipation(broadcasterId: string): Promise<void> {
        const now = Date.now();
        if ((this.nextPrune.get(broadcasterId) ?? 0) > now) return;
        this.nextPrune.set(broadcasterId, now + PRUNE_INTERVAL_MS);
        try {
            await pool.query(
                `
                    DELETE FROM twitch_regular_participation
                    WHERE broadcaster_id = $1 AND stream_started_at < $2
                `,
                [broadcasterId, new Date(now - this.config.windowMs)],
            );
        } catch (error: unknown) {
            // Leave the throttle in place if the database cannot prune.
            console.error('[REGULAR] Could not prune old stream participation:', error);
        }
    }

    private async getDecision(
        broadcasterId: string,
        viewerId: string,
    ): Promise<boolean | undefined> {
        const result = await pool.query<{ active: boolean }>(
            `
                SELECT revoked_at IS NULL AS active FROM twitch_regulars
                WHERE broadcaster_id = $1 AND viewer_id = $2
            `,
            [broadcasterId, viewerId],
        );
        return result.rows[0]?.active;
    }

    private async getFollowDate(broadcasterId: string, viewerId: string): Promise<Date | null> {
        const key = JSON.stringify([broadcasterId, viewerId]);
        const now = Date.now();
        const cached = this.followDates.get(key);
        if (cached && now < cached.expiresAt) return cached.value;

        const { data } = await this.apiClient.asUser(this.botUserId, (ctx) =>
            ctx.channels.getChannelFollowers(broadcasterId, viewerId),
        );
        const value = data[0]?.followDate ?? null;
        remember(this.followDates, key, { expiresAt: now + FOLLOW_CACHE_MS, value });
        return value;
    }

    private async grantIfEligible(broadcasterId: string, viewerId: string): Promise<boolean> {
        const existing = await this.getDecision(broadcasterId, viewerId);
        if (existing !== undefined) return existing;

        const cutoff = new Date(Date.now() - this.config.windowMs);
        const followCutoff = Date.now() - this.config.followDaysMs;
        const result = await pool.query<{ eligible: boolean }>(
            `
                SELECT COUNT(*) >= $4 AS eligible
                FROM twitch_regular_participation
                WHERE broadcaster_id = $1 AND viewer_id = $2 AND stream_started_at >= $3
            `,
            [broadcasterId, viewerId, cutoff, this.config.minStreams],
        );
        if (!result.rows[0]?.eligible) return false;

        const followDate = await this.getFollowDate(broadcasterId, viewerId);
        if (!followDate || !(followDate.getTime() <= followCutoff)) return false;

        // A moderator's revocation, including an opt-out before the grant, wins.
        const inserted = await pool.query(
            `
                INSERT INTO twitch_regulars (broadcaster_id, viewer_id, granted_at)
                VALUES ($1, $2, NOW())
                ON CONFLICT (broadcaster_id, viewer_id) DO NOTHING
            `,
            [broadcasterId, viewerId],
        );
        if (inserted.rowCount) {
            console.log(`[REGULAR] Granted link access in ${broadcasterId} to ${viewerId}.`);
            return true;
        }
        return (await this.getDecision(broadcasterId, viewerId)) === true;
    }
}