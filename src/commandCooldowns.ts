const cooldowns = new Map<string, number>();

export function tryUseCommand(
    platform: string,
    channel: string,
    commandName: string,
    cooldownSeconds: number,
): boolean {
    if (cooldownSeconds <= 0) {
        return true;
    }

    const now = Date.now();

    for (const [key, expiresAt] of cooldowns) {
        if (expiresAt <= now) {
            cooldowns.delete(key);
        }
    }

    const key = JSON.stringify([
        platform,
        channel.toLowerCase(),
        commandName.toLowerCase(),
    ]);

    const expiresAt = cooldowns.get(key);

    if (expiresAt !== undefined && expiresAt > now) {
        return false;
    }

    cooldowns.set(key, now + cooldownSeconds * 1000);

    return true;
}