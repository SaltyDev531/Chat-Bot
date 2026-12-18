export const MAX_LINK_TIMEOUT_SECONDS = 30 * 60;

export function getLinkTimeoutSeconds(
    infractionCount: number,
): number {
    if (
        !Number.isSafeInteger(infractionCount) ||
        infractionCount < 1
    ) {
        throw new Error(
            'Link infraction count must be a positive integer.',
        );
    }

    switch (infractionCount) {
        case 1:
            return 0;
        case 2:
            return 30;
        case 3:
            return 2 * 60;
        case 4:
            return 10 * 60;
        default:
            return MAX_LINK_TIMEOUT_SECONDS;
    }
}