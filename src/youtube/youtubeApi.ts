// Small YouTube Data API client using fetch. No extra packages needed.

const API = 'https://www.googleapis.com/youtube/v3';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

export class YouTubeApiError extends Error {
    constructor(
        readonly status: number,
        readonly reason: string,
        message: string,
    ) {
        super(message);
    }
}

// Tracks quota units spent today (resets at midnight Pacific, like Google's quota).
class QuotaTracker {
    private used = 0;
    private day = QuotaTracker.pacificDay();

    constructor(readonly dailyBudget: number) {}

    private static pacificDay(): string {
        return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
    }

    private rollover(): void {
        const today = QuotaTracker.pacificDay();
        if (today !== this.day) {
            this.day = today;
            this.used = 0;
        }
    }

    canSpend(units: number): boolean {
        this.rollover();
        return this.used + units <= this.dailyBudget;
    }

    spend(units: number): void {
        this.rollover();
        this.used += units;
    }

    get usedToday(): number {
        this.rollover();
        return this.used;
    }

    exhaust(): void {
        this.rollover();
        this.used = this.dailyBudget;
    }
}

export interface LiveChatMessage {
    id: string;
    snippet: {
        type: string;
        publishedAt: string;
        displayMessage?: string;
        textMessageDetails?: { messageText: string };
    };
    authorDetails: {
        channelId: string;
        displayName: string;
        isChatOwner: boolean;
        isChatModerator: boolean;
    };
}

export interface LiveChatPage {
    items: LiveChatMessage[];
    nextPageToken?: string;
    pollingIntervalMillis: number;
    offlineAt?: string;
}

export class YouTubeApi {
    private accessToken = '';
    private expiresAt = 0;
    readonly quota: QuotaTracker;

    constructor(
        private readonly clientId: string,
        private readonly clientSecret: string,
        private readonly refreshToken: string,
        dailyBudget: number,
    ) {
        this.quota = new QuotaTracker(dailyBudget);
    }

    private async getAccessToken(): Promise<string> {
        if (this.accessToken && Date.now() < this.expiresAt - 60_000) {
            return this.accessToken;
        }

        const response = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: this.clientId,
                client_secret: this.clientSecret,
                refresh_token: this.refreshToken,
                grant_type: 'refresh_token',
            }),
        });

        if (!response.ok) {
            throw new YouTubeApiError(
                response.status,
                'tokenRefreshFailed',
                'YouTube token refresh failed. Run pnpm youtube:authorize again.',
            );
        }

        const data = await response.json() as { access_token: string; expires_in: number };
        this.accessToken = data.access_token;
        this.expiresAt = Date.now() + data.expires_in * 1000;
        return this.accessToken;
    }

    private async request<T>(
        method: 'GET' | 'POST',
        path: string,
        params: Record<string, string>,
        cost: number,
        body?: unknown,
    ): Promise<T> {
        if (!this.quota.canSpend(cost)) {
            throw new YouTubeApiError(403, 'localBudgetReached', 'Daily YouTube quota budget reached.');
        }

        const url = new URL(`${API}/${path}`);
        url.search = new URLSearchParams(params).toString();

        const response = await fetch(url, {
            method,
            headers: {
                Authorization: `Bearer ${await this.getAccessToken()}`,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });

        // Google charges for failed requests too.
        this.quota.spend(cost);

        if (!response.ok) {
            const error = await response.json().catch(() => undefined) as
                { error?: { message?: string; errors?: { reason?: string }[] } } | undefined;
            const reason = error?.error?.errors?.[0]?.reason ?? 'unknown';
            if (reason === 'quotaExceeded') this.quota.exhaust();
            throw new YouTubeApiError(
                response.status,
                reason,
                `YouTube API ${path} failed (${response.status} ${reason}): ${error?.error?.message ?? ''}`,
            );
        }

        return await response.json() as T;
    }

    // 1 unit. Returns the bot's own channel.
    async getMyChannel(): Promise<{ id: string; title: string }> {
        const data = await this.request<{ items?: { id: string; snippet: { title: string } }[] }>(
            'GET', 'channels', { part: 'snippet', mine: 'true' }, 1,
        );
        const channel = data.items?.[0];
        if (!channel) throw new Error('This Google account has no YouTube channel.');
        return { id: channel.id, title: channel.snippet.title };
    }

    // 2 units. Looks at the channel's newest uploads for a live broadcast.
    async findLiveChatId(channelId: string): Promise<{ videoId: string; liveChatId: string } | undefined> {
        const uploadsPlaylist = `UU${channelId.slice(2)}`;
        const playlist = await this.request<{ items?: { contentDetails: { videoId: string } }[] }>(
            'GET', 'playlistItems',
            { part: 'contentDetails', playlistId: uploadsPlaylist, maxResults: '5' },
            1,
        );
        const ids = (playlist.items ?? []).map(item => item.contentDetails.videoId);
        if (ids.length === 0) return undefined;
        return this.getLiveChatIdForVideos(ids);
    }

    // 1 unit. Use directly when you already know the video ID.
    async getLiveChatIdForVideos(videoIds: string[]): Promise<{ videoId: string; liveChatId: string } | undefined> {
        const videos = await this.request<{
            items?: {
                id: string;
                snippet: { liveBroadcastContent: string };
                liveStreamingDetails?: { activeLiveChatId?: string };
            }[];
        }>('GET', 'videos', { part: 'snippet,liveStreamingDetails', id: videoIds.join(',') }, 1);

        for (const video of videos.items ?? []) {
            const liveChatId = video.liveStreamingDetails?.activeLiveChatId;
            if (video.snippet.liveBroadcastContent === 'live' && liveChatId) {
                return { videoId: video.id, liveChatId };
            }
        }
        return undefined;
    }

    // 5 units per call.
    async listMessages(liveChatId: string, pageToken?: string): Promise<LiveChatPage> {
        const params: Record<string, string> = {
            liveChatId,
            part: 'snippet,authorDetails',
            maxResults: '2000',
        };
        if (pageToken) params.pageToken = pageToken;
        const page = await this.request<Partial<LiveChatPage>>('GET', 'liveChat/messages', params, 5);
        return {
            items: page.items ?? [],
            nextPageToken: page.nextPageToken,
            pollingIntervalMillis: page.pollingIntervalMillis ?? 5000,
            offlineAt: page.offlineAt,
        };
    }

    // 20 units per message.
    async sendMessage(liveChatId: string, text: string): Promise<void> {
        // YouTube chat messages are limited to 200 characters.
        const messageText = text.length > 200 ? `${text.slice(0, 197)}...` : text;
        await this.request('POST', 'liveChat/messages', { part: 'snippet' }, 20, {
            snippet: {
                liveChatId,
                type: 'textMessageEvent',
                textMessageDetails: { messageText },
            },
        });
    }
}
