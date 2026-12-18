// Regulars manager. Opens from the Regulars card on the dashboard.
// Kept separate from app.js so it can be added with two lines in index.html.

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

function shortDate(iso) {
    return iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

// ---------- Dialog markup (built here so index.html only needs a <script> tag) ----------

const dialog = el('dialog', 'editor regulars-dialog');
dialog.id = 'regulars-dialog';
dialog.innerHTML = `
    <div class="regulars-body">
        <header class="editor-head">
            <h2>Regulars</h2>
            <button class="btn btn-ghost" type="button" data-regulars-close>Close</button>
        </header>
        <p id="regulars-note" class="regulars-note" hidden></p>
        <form id="regulars-add" class="alias-add">
            <div class="name-input field">
                <span class="bang">@</span>
                <input id="regulars-login" maxlength="25" placeholder="twitch username" autocomplete="off"
                    autocapitalize="off" spellcheck="false" aria-label="Twitch username to add">
            </div>
            <button class="btn btn-primary" type="submit">Add</button>
        </form>
        <p id="regulars-message" class="form-error" role="status"></p>
        <div class="regulars-tabs" role="tablist">
            <button type="button" role="tab" class="regulars-tab" data-tab="active" aria-selected="true">Active <span id="regulars-active-count"></span></button>
            <button type="button" role="tab" class="regulars-tab" data-tab="blocked" aria-selected="false">Removed <span id="regulars-blocked-count"></span></button>
        </div>
        <ul id="regulars-list" class="regulars-list"></ul>
    </div>
`;
document.body.append(dialog);

let data = null;
let tab = 'active';
const armed = new Map(); // viewer id -> timer, for two-tap remove

function setMessage(text, ok = false) {
    const node = $('regulars-message');
    node.textContent = text;
    node.classList.toggle('is-ok', ok);
}

function render() {
    if (!data) return;
    $('regulars-active-count').textContent = String(data.active.length);
    $('regulars-blocked-count').textContent = String(data.blocked.length);

    const note = $('regulars-note');
    note.hidden = data.enabled;
    note.textContent = 'Regulars are turned off in the bot. Changes are saved, but links are only allowed once TWITCH_REGULARS_ENABLED=true.';

    for (const button of dialog.querySelectorAll('.regulars-tab')) {
        button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    }

    const list = $('regulars-list');
    list.replaceChildren();
    const entries = tab === 'active' ? data.active : data.blocked;

    if (entries.length === 0) {
        list.append(el('li', 'empty', tab === 'active'
            ? 'No regulars yet. Add one above, or they qualify automatically.'
            : 'Nobody removed. Removed viewers show here and are not re-added automatically.'));
        return;
    }

    for (const entry of entries) {
        const row = el('li', 'regulars-row');
        const text = el('span', 'regulars-text');
        text.append(el('span', 'regulars-name', entry.displayName ?? `Viewer ${entry.id}`));
        text.append(el('span', 'regulars-meta', tab === 'active'
            ? `Since ${shortDate(entry.grantedAt)}`
            : `Removed ${shortDate(entry.revokedAt)}`));
        row.append(text);

        const button = el('button', tab === 'active' ? 'btn btn-danger btn-small' : 'btn btn-small');
        button.type = 'button';
        button.textContent = tab === 'active' ? 'Remove' : 'Unblock';
        button.addEventListener('click', () => (tab === 'active' ? remove(entry, button) : unblock(entry)));
        row.append(button);
        list.append(row);
    }
}

async function load() {
    try {
        data = await api('/api/regulars');
        render();
    } catch (error) {
        setMessage(error.message);
    }
}

async function act(body) {
    setMessage('');
    try {
        const result = await api('/api/regulars', body);
        setMessage(result.message, true);
        await load();
        return true;
    } catch (error) {
        setMessage(error.message);
        return false;
    }
}

// Two taps to remove, so a stray touch can't take someone's link access away.
function remove(entry, button) {
    if (!armed.has(entry.id)) {
        button.textContent = 'Tap again';
        button.dataset.armed = 'true';
        armed.set(entry.id, setTimeout(() => {
            armed.delete(entry.id);
            button.textContent = 'Remove';
            button.dataset.armed = 'false';
        }, 3000));
        return;
    }
    clearTimeout(armed.get(entry.id));
    armed.delete(entry.id);
    act({ action: 'remove', id: entry.id });
}

function unblock(entry) {
    act({ action: 'unblock', id: entry.id });
}

$('regulars-add').addEventListener('submit', async (event) => {
    event.preventDefault();
    const login = $('regulars-login').value.trim();
    if (!login) return;
    if (await act({ action: 'add', login })) {
        $('regulars-login').value = '';
        tab = 'active';
        render();
    }
});

for (const button of dialog.querySelectorAll('.regulars-tab')) {
    button.addEventListener('click', () => {
        tab = button.dataset.tab;
        render();
    });
}

dialog.querySelector('[data-regulars-close]').addEventListener('click', () => dialog.close());

function open() {
    setMessage('');
    tab = 'active';
    data = null;
    $('regulars-list').replaceChildren(el('li', 'empty', 'Loading…'));
    dialog.showModal();
    load();
}

// ---------- Make the Regulars card open the dialog ----------

const card = $('kpi-regulars')?.closest('.kpi');
if (card) {
    card.classList.add('kpi-button');
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', 'Manage regulars');
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
        }
    });
}
