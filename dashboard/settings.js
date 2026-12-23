// The owner-only Settings tab. The bot picks up saved changes within about 10 seconds.

const $ = (id) => document.getElementById(id);
const form = $('settings-form');
const result = $('settings-result');
const numbers = ['autoMinLines', 'autoWindowSeconds', 'autoCooldownSeconds'];
let dirty = false;

async function api(body) {
    const response = await fetch('/api/settings', {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-ChatBot-Dashboard': '1' },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

const fields = form.elements;

function fill(settings) {
    fields.welcomeEnabled.checked = settings.welcomeEnabled;
    fields.welcomeText.value = settings.welcomeText;
    fields.linkWarningText.value = settings.linkWarningText;
    fields.autoCommands.value = settings.autoCommands.join(', ');
    for (const name of numbers) fields[name].value = settings[name];
    dirty = false;
    $('settings-save').disabled = false;
}

async function load() {
    try {
        fill((await api()).settings);
    } catch (error) {
        $('settings-save').disabled = true;
        result.textContent = error.message;
    }
}

async function send(body) {
    result.textContent = 'Saving…';
    try {
        const sent = await api(body);
        fill(sent.settings);
        result.textContent = sent.message;
    } catch (error) {
        result.textContent = error.message;
    }
}

form.addEventListener('input', () => { dirty = true; result.textContent = ''; });
form.addEventListener('submit', (event) => {
    event.preventDefault();
    const settings = {
        welcomeEnabled: fields.welcomeEnabled.checked,
        welcomeText: fields.welcomeText.value,
        linkWarningText: fields.linkWarningText.value,
        autoCommands: fields.autoCommands.value.split(',').map((name) => name.trim()).filter(Boolean),
    };
    for (const name of numbers) settings[name] = Number(fields[name].value);
    send({ settings });
});

// Two taps, because this throws away every change made here.
const reset = $('settings-reset');
let armTimer;
function disarm() {
    clearTimeout(armTimer);
    delete reset.dataset.armed;
    reset.textContent = 'Use .env values';
}
reset.addEventListener('click', () => {
    if (!reset.dataset.armed) {
        reset.dataset.armed = 'true';
        reset.textContent = 'Tap again to reset';
        armTimer = setTimeout(disarm, 4000);
        return;
    }
    disarm();
    send({ reset: true });
});

// Refresh on each visit, but never over unsaved edits.
document.querySelector('[data-tab-button="settings"]').addEventListener('click', () => {
    if (!dirty) { result.textContent = ''; load(); }
});
