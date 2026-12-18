// "Commands used" full list. Opens from the See all button on the Top commands panel.
// Same bars as the top 5, but for every command used in the current or last stream.

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

async function loadSummary() {
    const response = await fetch('/api/summary', {
        credentials: 'same-origin',
        headers: { 'X-ChatBot-Dashboard': '1' },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

const dialog = el('dialog', 'editor cmdstats-dialog');
dialog.innerHTML = `
    <div class="cmdstats-body">
        <header class="editor-head">
            <h2 id="cmdstats-title">Commands used</h2>
            <button class="btn btn-ghost" type="button" data-cmdstats-close>Close</button>
        </header>
        <div class="cmdstats-tools">
            <span class="legend"><span><i class="legend-twitch"></i>Twitch</span><span><i class="legend-youtube"></i>YouTube</span></span>
            <label class="cmdstats-toggle"><input id="cmdstats-unused" type="checkbox"> Show unused</label>
        </div>
        <p id="cmdstats-message" class="form-error" role="status"></p>
        <ol id="cmdstats-list" class="top-list cmdstats-list"></ol>
    </div>
`;
document.body.append(dialog);

let summary = null;

function render() {
    if (!summary) return;
    const scope = summary.stream.status === 'live' ? 'this stream' : 'last stream';
    const used = summary.commandUses.all ?? summary.commandUses.top;
    $('cmdstats-title').textContent = `Commands used, ${scope} (${summary.commandUses.total})`;

    const rows = used.map((item) => ({ ...item }));
    if ($('cmdstats-unused').checked) {
        const usedNames = new Set(used.map((item) => item.name));
        for (const command of summary.commands.list) {
            if (!usedNames.has(command.name)) rows.push({ name: command.name, uses: 0, twitch: 0, youtube: 0 });
        }
    }

    const list = $('cmdstats-list');
    list.replaceChildren();
    if (rows.length === 0) {
        list.append(el('li', 'empty', `No commands used ${scope} yet.`));
        return;
    }

    const max = Math.max(1, ...rows.map((item) => item.uses));
    for (const item of rows) {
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

async function open() {
    $('cmdstats-message').textContent = '';
    $('cmdstats-list').replaceChildren(el('li', 'empty', 'Loading…'));
    dialog.showModal();
    try {
        summary = await loadSummary();
        render();
    } catch (error) {
        $('cmdstats-list').replaceChildren();
        $('cmdstats-message').textContent = error.message;
    }
}

$('cmdstats-unused').addEventListener('change', render);
dialog.querySelector('[data-cmdstats-close]').addEventListener('click', () => dialog.close());
$('top-all')?.addEventListener('click', open);

// The Commands used card opens the same list.
const card = $('kpi-uses')?.closest('.kpi');
if (card) {
    card.classList.add('kpi-button', 'kpi-see-all');
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', 'See every command used');
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
        }
    });
}
