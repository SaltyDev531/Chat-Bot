import { pool } from '../../command-storage/database/database.ts';
import { getBroadcaster, getUserByLogin, getUsersByIds } from '../twitchApp.ts';

// Same rules as !regular and !unregular in chat:
// - active:  granted and not revoked
// - blocked: revoked; the bot won't grant them automatically again
// Clearing a blocked entry deletes it, so they can qualify automatically again.

export interface RegularEntry {
    id: string;
    login: string | null;
    displayName: string | null;
    grantedAt: string | null;
    revokedAt: string | null;
}

export interface RegularsList {
    enabled: boolean;
    active: RegularEntry[];
    blocked: RegularEntry[];
}

export async function listRegulars(): Promise<RegularsList> {
    const broadcaster = await getBroadcaster();
    const result = await pool.query<{ viewer_id: string; granted_at: Date | null; revoked_at: Date | null }>(`
        SELECT viewer_id, granted_at, revoked_at
        FROM twitch_regulars
        WHERE broadcaster_id = $1
        ORDER BY COALESCE(revoked_at, granted_at) DESC NULLS LAST
    `, [broadcaster.id]);

    let users = new Map<string, { login: string; displayName: string } | null>();
    try {
        users = await getUsersByIds(result.rows.map(row => row.viewer_id));
    } catch (error: unknown) {
        // Names are nice to have; show IDs if Twitch can't be reached.
        console.error('[DASHBOARD] Could not look up regular names:', error instanceof Error ? error.message : error);
    }

    const entries = result.rows.map(row => {
        const user = users.get(row.viewer_id);
        return {
            id: row.viewer_id,
            login: user?.login ?? null,
            displayName: user?.displayName ?? null,
            grantedAt: row.granted_at?.toISOString() ?? null,
            revokedAt: row.revoked_at?.toISOString() ?? null,
        };
    });

    return {
        enabled: process.env.TWITCH_REGULARS_ENABLED?.trim() === 'true',
        active: entries.filter(entry => entry.grantedAt && !entry.revokedAt),
        blocked: entries.filter(entry => entry.revokedAt),
    };
}

export interface RegularResult {
    ok: boolean;
    message: string;
}

export async function runRegularAction(body: unknown): Promise<RegularResult> {
    if (typeof body !== 'object' || body === null) return { ok: false, message: 'Invalid request.' };
    const input = body as Record<string, unknown>;
    const broadcaster = await getBroadcaster();

    if (input.action === 'add') {
        const login = typeof input.login === 'string' ? input.login.trim().replace(/^@/, '').toLowerCase() : '';
        if (!/^[a-z0-9_]{1,25}$/.test(login)) return { ok: false, message: 'Enter a Twitch username.' };

        const user = await getUserByLogin(login);
        if (!user) return { ok: false, message: `Twitch user "${login}" was not found.` };
        if (user.id === broadcaster.id) return { ok: false, message: 'The broadcaster can already post links.' };

        // Same query as !regular: grant, and clear any earlier removal.
        await pool.query(`
            INSERT INTO twitch_regulars (broadcaster_id, viewer_id, granted_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (broadcaster_id, viewer_id)
            DO UPDATE SET
                granted_at = COALESCE(twitch_regulars.granted_at, EXCLUDED.granted_at),
                revoked_at = NULL
        `, [broadcaster.id, user.id]);
        return { ok: true, message: `${user.displayName} is now a regular.` };
    }

    const id = typeof input.id === 'string' && /^\d{1,20}$/.test(input.id) ? input.id : undefined;
    if (!id) return { ok: false, message: 'Invalid viewer.' };
    const name = (await getUsersByIds([id]).catch(() => new Map())).get(id)?.displayName ?? `viewer ${id}`;

    if (input.action === 'remove') {
        // Same query as !unregular: blocks automatic re-granting.
        await pool.query(`
            INSERT INTO twitch_regulars (broadcaster_id, viewer_id, revoked_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (broadcaster_id, viewer_id)
            DO UPDATE SET revoked_at = COALESCE(twitch_regulars.revoked_at, EXCLUDED.revoked_at)
        `, [broadcaster.id, id]);
        return { ok: true, message: `Removed ${name}. They won't be re-added automatically.` };
    }

    if (input.action === 'unblock') {
        const deleted = await pool.query(
            'DELETE FROM twitch_regulars WHERE broadcaster_id = $1 AND viewer_id = $2 AND revoked_at IS NOT NULL',
            [broadcaster.id, id],
        );
        return deleted.rowCount
            ? { ok: true, message: `Unblocked ${name}. They can qualify automatically again.` }
            : { ok: false, message: `${name} isn't blocked.` };
    }

    return { ok: false, message: 'Unknown action.' };
}
