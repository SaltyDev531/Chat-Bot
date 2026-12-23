// The owner-only Schedule tab: one editable Discord post per week.

const $ = (id) => document.getElementById(id);
const weekInput = $('schedule-week');
const rows = $('schedule-streams');
const notes = $('schedule-notes');
const ping = $('schedule-ping');
const save = $('schedule-save');
const draft = $('schedule-draft');
const result = $('schedule-result');
let ready = false;
let posted = false;
let hasRole = false;
let busy = false;
let loaded = false;
let fetched = null; // The week whose saved data is on screen.
let armTimer;

async function api(path, body) {
    const response = await fetch(path, {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-ChatBot-Dashboard': '1' },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// Times are read in this device's time zone, then sent as an absolute moment.
const unix = (date, time) => Math.floor(new Date(`${date}T${time}`).getTime() / 1000);
const shortDate = (s) => new Date(s * 1000).toLocaleDateString([], { month: 'numeric', day: 'numeric', year: '2-digit' });
const shortTime = (s) => new Date(s * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function input(type, value, label) {
    const node = document.createElement('input');
    node.type = type;
    node.value = value;
    node.setAttribute('aria-label', label);
    return node;
}

function addRow(stream) {
    const row = document.createElement('div');
    row.className = 'schedule-row';
    const when = stream ? new Date(stream.at * 1000) : null;
    // A new row never starts in the past: today, or tomorrow once 5:30 PM has gone by.
    const next = new Date();
    if (unix(isoDate(next), '17:30') <= Date.now() / 1000) next.setDate(next.getDate() + 1);
    const earliest = isoDate(next);
    const date = input('date', when ? isoDate(when) : (weekInput.value > earliest ? weekInput.value : earliest), 'Stream date');
    const time = input('time', when ? `${pad(when.getHours())}:${pad(when.getMinutes())}` : '17:30', 'Stream time');
    const title = input('text', stream?.title ?? '', 'Stream title');
    title.placeholder = 'Title';
    title.maxLength = 100;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-ghost';
    remove.textContent = '✕';
    remove.setAttribute('aria-label', 'Remove stream');
    remove.addEventListener('click', () => { row.remove(); changed(); });
    row.append(date, time, title, remove);
    rows.append(row);
}

function read() {
    const streams = [...rows.children].map((row) => {
        const [date, time, title] = row.querySelectorAll('input');
        return { at: date.value && time.value ? unix(date.value, time.value) : null, title: title.value.trim() };
    });
    return {
        week: weekInput.value,
        weekAt: weekInput.value ? unix(weekInput.value, '12:00') : null,
        streams,
        notes: notes.value.trim(),
        ping: hasRole && ping.checked,
    };
}

function update() {
    clearTimeout(armTimer);
    delete save.dataset.armed;
    save.textContent = posted ? 'Update post' : 'Post schedule';
    const data = read();
    const lines = [];
    if (data.ping) lines.push('@Schedule Alerts', '');
    lines.push(`Schedule for the week of ${data.weekAt ? shortDate(data.weekAt) : '…'} (times are approximate and dates may change)`);
    for (const s of [...data.streams].filter((s) => s.at).sort((a, b) => a.at - b.at)) {
        lines.push('', `${shortDate(s.at)} @ ${shortTime(s.at)}${s.title ? ` - ${s.title}` : ''}`);
    }
    const bullets = data.notes.split('\n').map((l) => l.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);
    if (bullets.length) lines.push('', 'Few agenda points:', ...bullets.map((l) => `• ${l}`));
    $('schedule-preview').textContent = lines.join('\n');
    $('schedule-add').disabled = rows.children.length >= 7;
    const complete = data.streams.every((s) => s.at);
    // Discord needs something to post. Save only may be empty, which clears the week.
    save.disabled = busy || !ready || !data.week || !complete || !(data.streams.length || data.notes);
    draft.disabled = busy || fetched !== data.week || !data.week || !complete;
}

function changed() {
    result.textContent = '';
    update();
}

async function load() {
    const week = weekInput.value;
    ready = false;
    fetched = null;
    update();
    try {
        const data = await api(`/api/schedule?week=${encodeURIComponent(week)}`);
        if (week !== weekInput.value) return;
        ({ ready, posted, hasRole } = data);
        $('schedule-ping-row').hidden = !hasRole;
        rows.textContent = '';
        for (const stream of data.schedule?.streams ?? []) addRow(stream);
        notes.value = data.schedule?.notes ?? '';
        ping.checked = data.schedule?.ping ?? true;
        result.textContent = ready ? '' : 'Set the Discord bot settings in .env first.';
        loaded = true;
        fetched = week;
    } catch (error) {
        result.textContent = error.message;
    }
    update();
}

$('schedule-zone').textContent = `Times are in ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`;
const sunday = new Date();
sunday.setDate(sunday.getDate() - sunday.getDay());
weekInput.value = isoDate(sunday);

// Load once when the tab is first opened, so switching tabs doesn't throw away edits.
document.querySelector('[data-tab-button="schedule"]').addEventListener('click', () => { if (!loaded) load(); });
weekInput.addEventListener('change', load);
$('schedule-add').addEventListener('click', () => { addRow(); changed(); });
rows.addEventListener('input', changed);
notes.addEventListener('input', changed);
ping.addEventListener('change', changed);

// Two taps to post, so a stray touch can't publish anything.
save.addEventListener('click', async () => {
    if (!save.dataset.armed) {
        save.dataset.armed = 'true';
        save.textContent = 'Tap again to confirm';
        armTimer = setTimeout(update, 4000);
        return;
    }
    busy = true;
    update();
    result.textContent = 'Saving…';
    try {
        const sent = await api('/api/schedule', read());
        posted = true;
        result.textContent = sent.message;
    } catch (error) {
        result.textContent = error.message;
    }
    busy = false;
    update();
});

// One tap: this only changes what !schedule answers.
draft.addEventListener('click', async () => {
    busy = true;
    update();
    result.textContent = 'Saving…';
    try {
        result.textContent = (await api('/api/schedule', { ...read(), post: false })).message;
    } catch (error) {
        result.textContent = error.message;
    }
    busy = false;
    update();
});

update();
