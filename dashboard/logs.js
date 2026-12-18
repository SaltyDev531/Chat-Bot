const MAX_LINES = 1000;

const dialog = document.createElement('dialog');
dialog.className = 'logs-dialog';
dialog.innerHTML = `
    <div class="logs-head">
        <h2>Logs</h2>
        <span class="logs-status">Connecting...</span>
        <select class="logs-source">
            <option value="all">Bot + Dashboard + Updates</option>
            <option value="bot">Bot</option>
            <option value="dashboard">Dashboard</option>
            <option value="updates">Updates and restarts</option>
            <option value="backup">Backups</option>
        </select>
        <button type="button" class="logs-pause">Pause</button>
        <button type="button" class="logs-clear">Clear</button>
        <button type="button" class="logs-close">Close</button>
    </div>
    <div class="logs-output"></div>`;
document.body.append(dialog);

const output = dialog.querySelector('.logs-output');
const status = dialog.querySelector('.logs-status');
const select = dialog.querySelector('.logs-source');
const pauseBtn = dialog.querySelector('.logs-pause');

let source = null;
let paused = false;
let queue = [];

function addLine(text) {
    const div = document.createElement('div');
    div.className = 'logs-line';
    if (/error|failed|exception/i.test(text)) div.classList.add('logs-error');
    else if (/warn|needs |missing/i.test(text)) div.classList.add('logs-warn');
    div.textContent = text;
    const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    output.append(div);
    while (output.childElementCount > MAX_LINES) output.firstElementChild.remove();
    if (atBottom) output.scrollTop = output.scrollHeight;
}

function connect() {
    disconnect();
    output.textContent = '';
    status.textContent = 'Connecting...';
    source = new EventSource(`/api/logs?source=${encodeURIComponent(select.value)}`);
    source.onopen = () => { status.textContent = paused ? 'Paused' : 'Live'; };
    source.onmessage = event => {
        const text = JSON.parse(event.data);
        if (paused) queue.push(text);
        else addLine(text);
    };
    source.onerror = () => {
        status.textContent = source.readyState === EventSource.CLOSED
            ? 'Disconnected (sign in again?)'
            : 'Reconnecting...';
    };
}

function disconnect() {
    if (source) source.close();
    source = null;
}

pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    status.textContent = paused ? 'Paused' : 'Live';
    if (!paused) {
        queue.forEach(addLine);
        queue = [];
    }
});
dialog.querySelector('.logs-clear').addEventListener('click', () => {
    output.textContent = '';
    queue = [];
});
dialog.querySelector('.logs-close').addEventListener('click', () => dialog.close());
select.addEventListener('change', connect);
dialog.addEventListener('close', disconnect);

const openBtn = document.createElement('button');
openBtn.type = 'button';
openBtn.id = 'logs-open';
openBtn.textContent = 'Logs';
openBtn.addEventListener('click', () => {
    dialog.showModal();
    connect();
});

const container = document.querySelector('#button-container');
if (container) {
    container.append(openBtn);
} else {
    console.warn('#button-container not found');
}
