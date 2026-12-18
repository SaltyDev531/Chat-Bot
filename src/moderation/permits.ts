const permits = new Map<string, number>();

export const PERMIT_SECONDS = 60;

function permitKey(channel: string, userId: string): string {
    return JSON.stringify([
        channel.trim().replace(/^#/, '').toLowerCase(),
        userId,
    ]);
}

function removeExpiredPermits(): void {
    const now = Date.now();

    for (const [key, expiresAt] of permits) {
        if (expiresAt <= now) {
            permits.delete(key);
        }
    }
}

export function grantPermit(channel: string, userId: string): void {
    removeExpiredPermits();

    permits.set(
        permitKey(channel, userId),
        Date.now() + PERMIT_SECONDS * 1000,
    );
}

export function consumePermit(channel: string, userId: string): boolean {
    removeExpiredPermits();
    return permits.delete(permitKey(channel, userId));
}