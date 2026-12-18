// Bookmarks viewer. Opens from the Bookmarks button in the top bar.
// Kept separate from app.js so it only needs a <script> tag and a button in index.html.

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

async function api(path, body) {
    const response = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        headers: body === undefined
            ? { 'X-ChatBot-Dashboard': '1' }
            : { 'Content-Type': 'application/json', 'X-ChatBot-Dashboard': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

// 3725 -> "1:02:05"
function clock(seconds) {
    if (seconds === null || seconds === undefined) return '–:––';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// 3725 -> "1h2m5s", the format Twitch VOD links use for ?t=
function twitchTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h${m}m${seconds % 60}s`;
}

function shortDate(iso) {
    return iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

// The clipboard API only works on HTTPS or localhost, so the Tailscale address needs a fallback.
async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // Must live inside the modal <dialog>, or the rest of the page is inert and can't be selected.
        const box = el('textarea');
        box.value = text;
        box.readOnly = true;
        box.className = 'bookmarks-copybox';
        (document.querySelector('#bookmarks-dialog') || document.body).append(box);
        box.focus();
        box.select();
        box.setSelectionRange(0, text.length);
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        box.remove();
        return ok;
    }
}

// ---------- Dialog markup ----------

const dialog = el('dialog', 'editor bookmarks-dialog');
dialog.id = 'bookmarks-dialog';
dialog.innerHTML = `
    <div class="bookmarks-body">
        <header class="editor-head">
            <h2>Bookmarks <span id="bookmarks-total" class="muted"></span></h2>
            <button class="btn btn-ghost" type="button" data-bookmarks-close>Close</button>
        </header>
        <input id="bookmarks-search" class="search" type="search" placeholder="Search notes, streams or names"
            autocomplete="off" aria-label="Search bookmarks">
        <p id="bookmarks-message" class="form-error" role="status"></p>
        <div id="bookmarks-list" class="bookmarks-list"></div>
    </div>
`;
document.body.append(dialog);

let data = null;
let filter = '';
const armed = new Map(); // bookmark id -> timer, for two-tap delete
let editingId = null;
const expanded = new Set(); // group keys the user opened; everything else stays collapsed

function groupKey(group) {
    return group.streamId ?? `first-${group.bookmarks[0]?.id}`;
}

function setMessage(text, ok = false) {
    const node = $('bookmarks-message');
    node.textContent = text;
    node.classList.toggle('is-ok', ok);
}

function matches(group, bookmark) {
    if (!filter) return true;
    const haystack = [bookmark.note, bookmark.createdByName, group.title, group.game].join(' ').toLowerCase();
    return haystack.includes(filter);
}

function timeLabel(group, bookmark) {
    const text = clock(bookmark.positionSeconds);
    if (group.vodUrl && bookmark.positionSeconds !== null) {
        const link = el('a', 'bookmark-time bookmark-time-link', text);
        link.href = `${group.vodUrl}?t=${twitchTime(bookmark.positionSeconds)}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = 'Open the VOD at this time';
        return link;
    }
    return el('span', 'bookmark-time', text);
}

function renderRow(group, bookmark) {
    const row = el('li', 'bookmark-row');
    row.append(timeLabel(group, bookmark));

    if (editingId === bookmark.id) {
        const input = el('input', 'bookmark-edit-input');
        input.value = bookmark.note;
        input.maxLength = 140;
        input.setAttribute('aria-label', 'Bookmark note');
        const save = el('button', 'btn btn-primary btn-small', 'Save');
        save.type = 'button';
        const cancel = el('button', 'btn btn-small', 'Cancel');
        cancel.type = 'button';
        const submit = async () => {
            const note = input.value.trim();
            if (!note) return;
            if (await act({ action: 'edit', id: bookmark.id, note })) editingId = null;
            render();
        };
        save.addEventListener('click', submit);
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
        cancel.addEventListener('click', () => { editingId = null; render(); });
        const buttons = el('span', 'bookmark-actions');
        buttons.append(save, cancel);
        row.append(input, buttons);
        queueMicrotask(() => input.focus());
        return row;
    }

    const text = el('span', 'bookmark-text');
    text.append(el('span', 'bookmark-note', bookmark.note));
    const meta = [`by ${bookmark.createdByName}`];
    if (!bookmark.markerCreated) meta.push('no Twitch marker');
    text.append(el('span', 'bookmark-meta', meta.join(' · ')));
    row.append(text);

    const actions = el('span', 'bookmark-actions');
    const edit = el('button', 'btn btn-small', 'Edit');
    edit.type = 'button';
    edit.addEventListener('click', () => { editingId = bookmark.id; render(); });
    const del = el('button', 'btn btn-danger btn-small', 'Delete');
    del.type = 'button';
    del.addEventListener('click', () => remove(bookmark, del));
    actions.append(edit, del);
    row.append(actions);
    return row;
}

function renderGroup(group, bookmarks) {
    const section = el('section', 'bookmark-group');

    const key = groupKey(group);
    // Searching or editing forces the group open so matches are never hidden.
    const isOpen = expanded.has(key) || Boolean(filter) || bookmarks.some((item) => item.id === editingId);
    section.classList.toggle('is-collapsed', !isOpen);

    const head = el('header', 'bookmark-group-head');
    const toggle = el('button', 'bookmark-toggle', isOpen ? '▾' : '▸');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(isOpen));
    toggle.setAttribute('aria-label', isOpen ? 'Collapse stream' : 'Expand stream');
    toggle.addEventListener('click', () => {
        if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
        render();
    });
    head.append(toggle);
    const title = el('span', 'bookmark-group-title');
    title.append(el('strong', undefined, group.title || 'Untitled stream'));
    const sub = [shortDate(group.startedAt)];
    if (group.game) sub.push(group.game);
    sub.push(`${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}`);
    title.append(el('span', 'bookmark-meta', sub.join(' · ')));
    title.addEventListener('click', () => toggle.click());
    head.append(title);

    const tools = el('span', 'bookmark-actions');
    if (group.vodUrl) {
        const vod = el('a', 'btn btn-small', 'Open VOD');
        vod.href = group.vodUrl;
        vod.target = '_blank';
        vod.rel = 'noopener noreferrer';
        tools.append(vod);
        // Hands the VOD to a small helper on the computer you're browsing from (see tools/vod-handler/).
        const download = el('a', 'btn btn-small', 'Download');
        download.href = `chatbot-vod://${encodeURIComponent(group.vodId)}`;
        download.title = 'Download the VOD to this computer (needs the vod-handler installed)';
        tools.append(download);
    } else {
        tools.append(el('span', 'bookmark-meta', 'VOD gone'));
    }
    const copy = el('button', 'btn btn-small', 'Copy times');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
        const lines = bookmarks.map((item) => `${clock(item.positionSeconds)} ${item.note}`);
        const ok = await copyText(lines.join('\n'));
        copy.textContent = ok ? 'Copied' : 'Copy failed';
        setTimeout(() => { copy.textContent = 'Copy times'; }, 1500);
    });
    tools.append(copy);
    head.append(tools);
    section.append(head);
    if (!isOpen) return section;

    const list = el('ul', 'bookmark-rows');
    for (const bookmark of bookmarks) list.append(renderRow(group, bookmark));
    section.append(list);
    return section;
}

function render() {
    if (!data) return;
    $('bookmarks-total').textContent = String(data.total);
    $('bookmarks-count').textContent = String(data.total);

    const list = $('bookmarks-list');
    list.replaceChildren();

    let shown = 0;
    for (const group of data.groups) {
        const bookmarks = group.bookmarks.filter((bookmark) => matches(group, bookmark));
        if (bookmarks.length === 0) continue;
        shown += bookmarks.length;
        list.append(renderGroup(group, bookmarks));
    }

    if (shown === 0) {
        list.append(el('p', 'empty', data.total === 0
            ? 'No bookmarks yet. Type !bookmark in chat while live.'
            : 'No bookmarks match your search.'));
    }
}

async function load() {
    try {
        data = await api('/api/bookmarks');
        render();
    } catch (error) {
        setMessage(error.message);
    }
}

async function act(body) {
    setMessage('');
    try {
        const result = await api('/api/bookmarks', body);
        setMessage(result.message, true);
        await load();
        return true;
    } catch (error) {
        setMessage(error.message);
        return false;
    }
}

// Two taps to delete, so a stray touch can't remove a bookmark.
function remove(bookmark, button) {
    if (!armed.has(bookmark.id)) {
        button.textContent = 'Tap again';
        button.dataset.armed = 'true';
        armed.set(bookmark.id, setTimeout(() => {
            armed.delete(bookmark.id);
            button.textContent = 'Delete';
            button.dataset.armed = 'false';
        }, 3000));
        return;
    }
    clearTimeout(armed.get(bookmark.id));
    armed.delete(bookmark.id);
    act({ action: 'delete', id: bookmark.id });
}

$('bookmarks-search').addEventListener('input', (event) => {
    filter = event.target.value.trim().toLowerCase();
    render();
});

dialog.querySelector('[data-bookmarks-close]').addEventListener('click', () => dialog.close());

function open() {
    setMessage('');
    editingId = null;
    $('bookmarks-list').replaceChildren(el('p', 'empty', 'Loading…'));
    dialog.showModal();
    load();
}

$('bookmarks-button')?.addEventListener('click', open);

// Keep the count in the top bar fresh. Checks often until you're signed in, then once a minute.
async function refreshCount() {
    let signedIn = false;
    try {
        const result = await api('/api/bookmarks');
        signedIn = true;
        $('bookmarks-count').textContent = String(result.total);
        $('bookmarks-button').hidden = false;
        if (dialog.open) {
            data = result;
            render();
        }
    } catch {
        // Not signed in or the database is unreachable. Try again soon.
    }
    setTimeout(refreshCount, signedIn ? 60_000 : 10_000);
}
refreshCount();
