import {
    countBookmarks,
    deleteBookmark,
    listBookmarks,
    updateBookmarkNote,
    type StoredBookmark,
} from '../../command-storage/database/bookmarkStore.ts';
import { getArchiveVods, getBroadcaster } from '../twitchApp.ts';

// Bookmarks grouped by stream, newest first, for the dashboard's Bookmarks window.

export interface BookmarkGroup {
    key: string;
    streamId: string | null;
    title: string | null;
    game: string | null;
    startedAt: string | null;
    // Only set while Twitch still has the VOD.
    vodUrl: string | null;
    vodId: string | null;
    bookmarks: StoredBookmark[];
}

export interface BookmarkList {
    total: number;
    groups: BookmarkGroup[];
}

export async function listBookmarkGroups(): Promise<BookmarkList> {
    const broadcaster = await getBroadcaster();
    const rows = await listBookmarks(broadcaster.id);

    let vods = new Map<string, string>();
    try {
        vods = await getArchiveVods(broadcaster.id);
    } catch (error: unknown) {
        // Links are a bonus. The saved notes and times still show without them.
        console.error('[DASHBOARD] Could not look up VODs:', error instanceof Error ? error.message : error);
    }

    const groups = new Map<string, BookmarkGroup>();
    for (const row of rows) {
        // Bookmarks with no stream ID (Twitch lookup failed) are grouped by day.
        const key = row.twitchStreamId ?? `day:${row.createdAt.slice(0, 10)}`;
        let group = groups.get(key);
        if (!group) {
            const vodId = row.twitchStreamId ? vods.get(row.twitchStreamId) : undefined;
            group = {
                key,
                streamId: row.twitchStreamId,
                title: row.streamTitle,
                game: row.streamGame,
                startedAt: row.streamStartedAt ?? row.createdAt,
                vodUrl: vodId ? `https://www.twitch.tv/videos/${vodId}` : null,
                vodId: vodId ?? null,
                bookmarks: [],
            };
            groups.set(key, group);
        }
        group.bookmarks.push(row);
    }

    // Inside a stream, show bookmarks in the order they happened.
    for (const group of groups.values()) {
        group.bookmarks.sort((a, b) =>
            (a.positionSeconds ?? Number.MAX_SAFE_INTEGER) - (b.positionSeconds ?? Number.MAX_SAFE_INTEGER)
            || a.createdAt.localeCompare(b.createdAt));
    }

    return { total: await countBookmarks(broadcaster.id), groups: [...groups.values()] };
}

export interface BookmarkResult {
    ok: boolean;
    message: string;
}

export async function runBookmarkAction(body: unknown): Promise<BookmarkResult> {
    if (typeof body !== 'object' || body === null) return { ok: false, message: 'Invalid request.' };
    const input = body as Record<string, unknown>;
    const id = typeof input.id === 'string' && /^\d{1,18}$/.test(input.id) ? input.id : undefined;
    if (!id) return { ok: false, message: 'Invalid bookmark.' };

    const broadcaster = await getBroadcaster();

    if (input.action === 'edit') {
        const note = typeof input.note === 'string' ? input.note : '';
        if (!note.trim()) return { ok: false, message: 'The note can\'t be empty.' };
        return (await updateBookmarkNote(broadcaster.id, id, note))
            ? { ok: true, message: 'Bookmark updated.' }
            : { ok: false, message: 'That bookmark no longer exists.' };
    }

    if (input.action === 'delete') {
        return (await deleteBookmark(broadcaster.id, id))
            ? { ok: true, message: 'Bookmark deleted.' }
            : { ok: false, message: 'That bookmark no longer exists.' };
    }

    return { ok: false, message: 'Unknown action.' };
}
