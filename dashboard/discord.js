// The owner-only Discord tab: write an announcement and post it as the bot.

const $ = (id) => document.getElementById(id);
const message = $('discord-message');
const ping = $('discord-ping');
const post = $('discord-post');
const result = $('discord-result');
let ready = false;
let armTimer;
let sending = false;

async function api(body) {
    const response = await fetch('/api/discord', {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-ChatBot-Dashboard': '1' },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
    return data;
}

function disarm() {
    clearTimeout(armTimer);
    delete post.dataset.armed;
    post.textContent = 'Post';
}

function update() {
    disarm();
    const prefix = ping.value === 'none' ? '' : ping.value === 'role' ? '@role\n' : `@${ping.value}\n`;
    const text = message.value.trim();
    $('discord-preview').textContent = text ? prefix + text : 'Your message appears here.';
    $('discord-count').textContent = `${message.value.length}/2000`;
    post.disabled = sending || !ready || !text;
}

async function open(tab) {
    document.body.dataset.tab = tab;
    for (const button of document.querySelectorAll('[data-tab-button]')) {
        button.setAttribute('aria-pressed', String(button.dataset.tabButton === tab));
    }
    if (tab !== 'discord') return;
    $('discord-target').textContent = 'Checking Discord…';
    try {
        const status = await api();
        ready = status.ready;
        $('discord-target').textContent = status.message;
        ping.querySelector('[value="role"]').hidden = !status.hasRole;
    } catch (error) {
        ready = false;
        $('discord-target').textContent = error.message;
    }
    update();
}

for (const button of document.querySelectorAll('[data-tab-button]')) {
    button.addEventListener('click', () => open(button.dataset.tabButton));
}
message.addEventListener('input', () => { result.textContent = ''; update(); });
ping.addEventListener('change', update);

// Two taps to post, so a stray touch can't announce anything.
post.addEventListener('click', async () => {
    if (!post.dataset.armed) {
        post.dataset.armed = 'true';
        post.textContent = 'Tap again to post';
        armTimer = setTimeout(disarm, 4000);
        return;
    }
    sending = true;
    update();
    result.textContent = 'Posting…';
    try {
        const sent = await api({ message: message.value, ping: ping.value });
        message.value = '';
        result.textContent = sent.message;
    } catch (error) {
        result.textContent = error.message;
    }
    sending = false;
    update();
});

update();
