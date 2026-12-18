// Mod actions list. Opens from the View actions button inside the Mod actions bar.
// Shows what the bot removed or timed out in the current or last stream, and clears itself with each new stream.

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

async function api(path) {
    const response = await fetch(path, { credentials: 'same-origin', headers: { 'X-ChatBot-Dashboard': '1' } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

function clockTime(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function lengthLabel(seconds) {
    if (!seconds) return '';
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    return `${Math.round(seconds / 3600)}h`;
}

const KINDS = {
    link_delete: { label: 'Link removed', group: 'links' },
    link_timeout: { label: 'Link timeout', group: 'timeouts' },
    word_delete: { label: 'Word removed', group: 'words' },
    word_timeout: { label: 'Word timeout', group: 'timeouts' },
    word_ban: { label: 'Ban', group: 'timeouts' },
};

const dialog = el('dialog', 'editor modactions-dialog');
dialog.id = 'modactions-dialog';
dialog.innerHTML = `
    <div class="modactions-body">
        <header class="editor-head">
            <h2 id="modactions-title">Mod actions</h2>
            <button class="btn btn-ghost" type="button" data-modactions-close>Close</button>
        </header>
        <div class="modactions-tools">
            <input id="modactions-search" class="search" type="search" placeholder="Search names or messages"
                autocomplete="off" aria-label="Search mod actions">
            <select id="modactions-filter" class="modactions-filter" aria-label="Filter mod actions">
                <option value="all">All</option>
                <option value="links">Links</option>
                <option value="words">Words</option>
                <option value="timeouts">Timeouts and bans</option>
                <option value="failed">Failed</option>
            </select>
        </div>
        <p id="modactions-message" class="form-error" role="status"></p>
        <ul id="modactions-list" class="modactions-list"></ul>
        <p class="modactions-note">Shows the current or last stream and starts fresh with each new stream. Records are kept 30 days.</p>
    </div>
`;
document.body.append(dialog);

let data = null;

function setMessage(text) {
    $('modactions-message').textContent = text;
}

function render() {
    if (!data) return;
    const when = data.streamStartedAt
        ? new Date(data.streamStartedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })
        : null;
    $('modactions-title').textContent = when
        ? `Mod actions · ${data.streamEndedAt ? 'stream of' : 'live since'} ${when}`
        : 'Mod actions';

    const query = $('modactions-search').value.trim().toLowerCase();
    const filter = $('modactions-filter').value;
    const rows = data.actions.filter((item) => {
        const kind = KINDS[item.type];
        if (filter === 'failed' ? item.succeeded : filter !== 'all' && kind?.group !== filter) return false;
        if (!query) return true;
        return [item.viewerName, item.messageText, item.detail].join(' ').toLowerCase().includes(query);
    });

    const list = $('modactions-list');
    list.replaceChildren();
    if (rows.length === 0) {
        list.append(el('li', 'empty', data.actions.length === 0
            ? 'Nothing removed yet this stream.'
            : 'No actions match.'));
        return;
    }

    for (const item of rows) {
        const kind = KINDS[item.type] ?? { label: item.type, group: 'all' };
        const row = el('li', `modaction-row${item.succeeded ? '' : ' is-failed'}`);

        const head = el('div', 'modaction-head');
        head.append(el('span', 'modaction-time', clockTime(item.occurredAt)));
        const label = item.timeoutSeconds ? `${kind.label} ${lengthLabel(item.timeoutSeconds)}` : kind.label;
        head.append(el('span', 'modaction-kind', label));
        head.append(el('strong', 'modaction-user', item.viewerName));
        if (item.detail) head.append(el('span', 'modaction-detail', item.detail));
        if (!item.succeeded) head.append(el('span', 'modaction-fail', 'Twitch refused'));
        row.append(head);

        // Message text is chat content, so it is only ever inserted as plain text.
        if (item.messageText) row.append(el('p', 'modaction-text', item.messageText));
        list.append(row);
    }
}

async function load() {
    try {
        data = await api('/api/mod-actions');
        render();
    } catch (error) {
        setMessage(error.message);
    }
}

function open() {
    setMessage('');
    data = null;
    $('modactions-list').replaceChildren(el('li', 'empty', 'Loading…'));
    dialog.showModal();
    load();
}

$('modactions-search').addEventListener('input', render);
$('modactions-filter').addEventListener('change', render);
dialog.querySelector('[data-modactions-close]').addEventListener('click', () => dialog.close());
$('mod-view')?.addEventListener('click', open);

// Keep an open list current while a stream is running.
setInterval(() => { if (dialog.open) load(); }, 10_000);
