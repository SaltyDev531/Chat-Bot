// Chat Bot dashboard. Plain JavaScript, no build step.

const REFRESH_MS = 10_000;
const $ = (id) => document.getElementById(id);

const state = {
    summary: null,
    user: null,
    lastOk: 0,
    editing: null, // command name being edited, or null when adding
    bootId: null,
};

// ---------- API ----------

async function api(path, body) {
    const options = body === undefined
        ? { headers: { 'X-ChatBot-Dashboard': '1' } }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ChatBot-Dashboard': '1' },
            body: JSON.stringify(body),
        };
    const response = await fetch(path, { ...options, credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
        showLogin();
        throw new Error(data.message || data.error || 'Sign in first.');
    }
    if (!response.ok) {
        const error = new Error(data.message || data.error || `Request failed (${response.status})`);
        error.status = response.status;
        throw error;
    }
    return data;
}

// ---------- Formatting ----------

function duration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '–';
    const totalMinutes = Math.floor(ms / 60_000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
    return hours > 0 ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m`;
}

function ago(iso) {
    if (!iso) return '';
    const ms = Date.now() - new Date(iso).getTime();
    if (ms < 60_000) return 'just now';
    return `${duration(ms)} ago`;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// ---------- Rendering ----------

function renderStatus() {
    const summary = state.summary;
    if (!summary) return;
    const { stream } = summary;

    const status = $('status');
    status.dataset.state = stream.status;
    const twitchState = stream.status === 'live' ? 'Live' : stream.status === 'offline' ? 'Offline' : 'No streams yet';
    $('status-label').textContent = `Twitch · ${twitchState}`;
    status.title = stream.source === 'twitch' ? 'Checked with Twitch' : 'From the bot database (Twitch unreachable)';

    if (stream.status === 'live') {
        $('uptime-label').textContent = 'Uptime';
        $('kpi-uptime').textContent = duration(Date.now() - new Date(stream.startedAt).getTime());
        $('kpi-uptime-sub').textContent = `Since ${new Date(stream.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } else if (stream.status === 'offline') {
        $('uptime-label').textContent = 'Last stream';
        if (stream.endedAt) {
            $('kpi-uptime').textContent = duration(new Date(stream.endedAt).getTime() - new Date(stream.startedAt).getTime());
            $('kpi-uptime-sub').textContent = `Ended ${ago(stream.endedAt)}`;
        } else {
            // The bot wasn't running when the stream ended, so only the start is known.
            $('kpi-uptime').textContent = new Date(stream.startedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
            $('kpi-uptime-sub').textContent = `Started ${new Date(stream.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
        }
    } else {
        $('uptime-label').textContent = 'Uptime';
        $('kpi-uptime').textContent = '–';
        $('kpi-uptime-sub').textContent = 'Waiting for first stream';
    }
}

function render() {
    const summary = state.summary;
    if (!summary) return;
    const scope = summary.stream.status === 'live' ? 'this stream' : 'last stream';

    renderStatus();

    $('kpi-uses').textContent = summary.commandUses.total;
    $('kpi-uses-sub').textContent = summary.commandUses.top[0]
        ? `Top: !${summary.commandUses.top[0].name}`
        : `None ${scope}`;

    // Mod actions: a slim collapsible bar under the summary cards. Everything the bot did to chat this stream.
    // Failed turns amber, even while collapsed, so a lost mod permission is noticed.
    const links = summary.links;
    const words = summary.wordActions ?? { deleted: 0, timeouts: 0, bans: 0, failed: 0 };
    const total = links.removed + words.deleted + words.timeouts + words.bans;
    const failed = links.failed + words.failed;
    $('links-summary').textContent = failed > 0
        ? `${total} ${total === 1 ? 'action' : 'actions'} · ${failed} failed`
        : `${total} ${total === 1 ? 'action' : 'actions'}`;
    $('links-card').classList.toggle('warn', failed > 0);
    $('links-removed').textContent = links.removed;
    $('mod-deleted').textContent = words.deleted;
    $('mod-timeouts').textContent = words.timeouts;
    $('mod-bans').textContent = words.bans;
    $('links-failed').textContent = failed;
    $('links-pending').textContent = links.pending;
    $('links-title').textContent = `Mod actions · ${scope}`;

    $('kpi-regulars').textContent = summary.regulars.active;
    $('kpi-regulars-sub').textContent = summary.regulars.addedThisWeek > 0
        ? `+${summary.regulars.addedThisWeek} this week`
        : 'Active';

    const yt = $('youtube-status');
const ytLabels = { live: 'Live', offline: 'Offline', paused: 'Out of quota', stopped: 'Not running', off: 'Off' };
yt.hidden = false;
yt.dataset.state = summary.youtube.status === 'live' ? 'live' : 'offline';
$('youtube-label').textContent = `YouTube · ${ytLabels[summary.youtube.status] ?? 'Off'}`;
yt.title = summary.youtube.quotaUsed !== null
    ? `Quota today: ${summary.youtube.quotaUsed}/${summary.youtube.quotaBudget}`
    : 'Run pnpm youtube:authorize';

    const userButton = $('user-button');
    userButton.hidden = !state.user;
    userButton.textContent = state.user === 'pi-screen' ? 'Pi screen' : `${state.user} · Sign out`;
    userButton.disabled = state.user === 'pi-screen';

    renderTop(scope);
    renderCommands();
}

function renderTop(scope) {
    const { top } = state.summary.commandUses;
    $('top-title').textContent = `Top commands, ${scope}`;
    const list = $('top-list');
    list.replaceChildren();

    if (top.length === 0) {
        list.append(el('li', 'empty', `No commands used ${scope} yet.`));
        return;
    }

    const max = top[0].uses;
    for (const item of top) {
        const row = el('li', 'top-item');
        row.title = `Twitch ${item.twitch} · YouTube ${item.youtube}`;
        row.append(el('span', 'top-name', `!${item.name}`), el('span', 'top-count', `${item.twitch} / ${item.youtube}`));
        const bar = el('span', 'top-bar');
        const twitchFill = el('span', 'top-bar-fill top-bar-twitch');
        const youtubeFill = el('span', 'top-bar-fill top-bar-youtube');
        bar.append(twitchFill, youtubeFill);
        row.append(bar);
        list.append(row);
        requestAnimationFrame(() => {
            twitchFill.style.width = `${(item.twitch / max) * 100}%`;
            youtubeFill.style.width = `${(item.youtube / max) * 100}%`;
        });
    }
}

function renderCommands() {
    const { commands } = state.summary;
    $('command-count').textContent = `${commands.enabled}/${commands.total}`;

    const query = $('search').value.trim().toLowerCase().replace(/^!/, '');
    const matches = commands.list.filter((command) =>
        !query ||
        command.name.includes(query) ||
        command.aliases.some((alias) => alias.includes(query)) ||
        command.response.toLowerCase().includes(query));

    const list = $('command-list');
    list.replaceChildren();

    if (commands.total === 0) {
        list.append(el('li', 'empty', 'No commands yet. Tap + Add to make one.'));
        return;
    }
    if (matches.length === 0) {
        list.append(el('li', 'empty', 'No matches.'));
        return;
    }

    for (const command of matches) {
        const item = el('li');
        const row = el('button', 'command-row');
        row.type = 'button';
        row.addEventListener('click', () => openEditor(command.name));

        const text = el('span');
        const title = el('span', 'command-name', `!${command.name}`);
        text.append(title);
        if (command.aliases.length) {
            text.append(el('span', 'command-aliases', command.aliases.map((alias) => `!${alias}`).join(' ')));
        }
        text.append(el('span', 'command-response', command.response));

        row.append(text);
        if (!command.enabled) row.append(el('span', 'badge', 'Off'));
        item.append(row);
        list.append(item);
    }
}

function renderClock() {
    $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (state.lastOk) {
        const seconds = Math.round((Date.now() - state.lastOk) / 1000);
        $('updated').textContent = seconds < 15 ? 'Updated just now' : `Updated ${ago(new Date(state.lastOk).toISOString())}`;
    }
    renderStatus();
}

// ---------- Data loading ----------

async function refresh() {
    try {
        const summary = await api('/api/summary');
        if (state.bootId && summary.bootId && summary.bootId !== state.bootId) {
            location.reload();
            return;
        }
        state.bootId = summary.bootId ?? state.bootId;
        state.summary = summary;
        state.user = summary.user;
        state.lastOk = Date.now();
        const banner = $('error-banner');
        const warnings = summary.warnings ?? [];
        banner.hidden = warnings.length === 0;
        banner.textContent = warnings.length ? `${warnings.join(', ')}. Check the dashboard log.` : '';
        showApp();
        render();
        if (state.editing && $('editor').open) syncEditor();
    } catch (error) {
        if (!state.summary) return;
        const banner = $('error-banner');
        banner.hidden = false;
        banner.textContent = `Can't reach the bot database. Showing data from ${ago(new Date(state.lastOk).toISOString())}.`;
    }
}

// ---------- Toast ----------

let toastTimer;
function toast(message, kind = 'ok') {
    const node = $('toast');
    node.textContent = message;
    node.dataset.kind = kind;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 3500);
}

// ---------- Editor ----------

function findCommand(name) {
    return state.summary?.commands.list.find((command) => command.name === name);
}

function openEditor(name) {
    state.editing = name ?? null;
    const command = name ? findCommand(name) : null;

    $('editor-title').textContent = command ? `!${command.name}` : 'New command';
    $('editor-name').value = command?.name ?? '';
    $('editor-name').readOnly = Boolean(command);
    $('editor-name-field').hidden = Boolean(command);
    $('editor-response').value = command?.response ?? '';
    $('editor-extra').hidden = !command;
    $('editor-delete').hidden = !command;
    disarmDelete();
    $('editor-error').textContent = '';
    $('alias-input').value = '';
    syncEditor();
    updateCount();

    $('editor').showModal();
    (command ? $('editor-response') : $('editor-name')).focus();
}

// Refresh the parts of the editor that can change from elsewhere (toggle, aliases).
function syncEditor() {
    const command = state.editing ? findCommand(state.editing) : null;
    if (!command) return;

    $('editor-enabled').setAttribute('aria-checked', String(command.enabled));

    const list = $('editor-aliases');
    list.replaceChildren();
    if (command.aliases.length === 0) list.append(el('li', 'empty', 'No aliases.'));
    for (const alias of command.aliases) {
        const chip = el('li', 'alias-chip', `!${alias}`);
        const remove = el('button', '', '×');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove alias !${alias}`);
        remove.addEventListener('click', () => act({ action: 'deletealias', alias }));
        chip.append(remove);
        list.append(chip);
    }
}

function updateCount() {
    $('editor-count').textContent = `${$('editor-response').value.length}/400`;
}

function closeEditor() {
    $('editor').close();
    state.editing = null;
}

let deleteTimer;
function disarmDelete() {
    const button = $('editor-delete');
    button.dataset.armed = 'false';
    button.textContent = 'Delete';
    clearTimeout(deleteTimer);
}

async function act(body, { closeOnSuccess = false } = {}) {
    $('editor-error').textContent = '';
    try {
        const result = await api('/api/commands', body);
        toast(result.message);
        if (closeOnSuccess) closeEditor();
        await refresh();
        return true;
    } catch (error) {
        if ($('editor').open) $('editor-error').textContent = error.message;
        else toast(error.message, 'error');
        return false;
    }
}

function wireEditor() {
    $('add-button').addEventListener('click', () => openEditor(null));
    $('editor-response').addEventListener('input', updateCount);
    for (const button of document.querySelectorAll('[data-close]')) {
        button.addEventListener('click', closeEditor);
    }
    $('editor').addEventListener('close', () => { state.editing = null; });

    $('editor-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const name = $('editor-name').value.trim().replace(/^!/, '');
        const response = $('editor-response').value;
        const save = $('editor-save');
        save.disabled = true;
        try {
            if (state.editing) {
                const current = findCommand(state.editing);
                if (current && current.response === response.replace(/\s+/g, ' ').trim()) {
                    closeEditor();
                    return;
                }
                await act({ action: 'edit', name: state.editing, response }, { closeOnSuccess: true });
            } else {
                await act({ action: 'add', name, response }, { closeOnSuccess: true });
            }
        } finally {
            save.disabled = false;
        }
    });

    $('editor-enabled').addEventListener('click', () => {
        const command = findCommand(state.editing);
        if (!command) return;
        act({ action: command.enabled ? 'disable' : 'enable', name: command.name });
    });

    $('alias-add').addEventListener('click', async () => {
        const alias = $('alias-input').value.trim().replace(/^!/, '');
        if (!alias) return;
        if (await act({ action: 'addalias', alias, name: state.editing })) $('alias-input').value = '';
    });
    $('alias-input').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            $('alias-add').click();
        }
    });

    // Two taps to delete, so a stray touch can't remove a command.
    $('editor-delete').addEventListener('click', () => {
        const button = $('editor-delete');
        if (button.dataset.armed !== 'true') {
            button.dataset.armed = 'true';
            button.textContent = 'Tap again to delete';
            deleteTimer = setTimeout(disarmDelete, 3000);
            return;
        }
        disarmDelete();
        act({ action: 'delete', name: state.editing }, { closeOnSuccess: true });
    });
}

// ---------- Sign-in ----------

function showLogin() {
    $('app').hidden = true;
    $('login-view').hidden = false;
    $('login-key').focus();
}

function showApp() {
    $('login-view').hidden = true;
    $('app').hidden = false;
}

function wireLogin() {
    $('login-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        $('login-error').textContent = '';
        try {
            await api('/api/login', { key: $('login-key').value });
            $('login-key').value = '';
            await refresh();
        } catch (error) {
            $('login-error').textContent = error.message;
        }
    });

    $('user-button').addEventListener('click', async () => {
        if (state.user === 'pi-screen') return;
        await api('/api/logout', {}).catch(() => {});
        state.summary = null;
        state.user = null;
        showLogin();
    });
}
// ---------- Start ----------

$('search').addEventListener('input', () => state.summary && renderCommands());
wireEditor();
wireLogin();
renderClock();
setInterval(renderClock, 1000);

const me = await fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({ user: null }));
if (me.user) {
    await refresh();
} else {
    showLogin();
}
setInterval(() => { if (state.user) refresh(); }, REFRESH_MS);
