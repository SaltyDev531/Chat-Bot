export interface ModerationContext {
    channel: string;
    username: string;
    userId: string;
    isBroadcaster: boolean;
    isMod: boolean;
}

export type ModerationDecision = 
    | { allowed: true }
    | {
        allowed: false;
        reason: string;
        domains: string[];
    };

