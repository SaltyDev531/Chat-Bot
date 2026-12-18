import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';

const sources: Record<string, string[]> = {
    all: ['chat-bot', 'chat-bot-dashboard', 'chat-bot-update'],
    bot: ['chat-bot'],
    dashboard: ['chat-bot-dashboard'],
    updates: ['chat-bot-update'],
    backup: ['chat-bot-backup'],
};
const MAX_STREAMS = 4;
let activeStreams = 0;

// Drops the hostname and "unit[pid]:" prefix so lines are shorter.
function tidy(line: string): string {
    return line.replace(/^(\S+)\s+\S+\s+[^\s:]+:\s/, '$1 ');
}

export function streamLogs(
    req: IncomingMessage,
    res: ServerResponse,
    choice: string | null,
    headers: Record<string, string>,
): void {
    const units = sources[choice ?? 'all'];
    if (!units) {
        res.writeHead(400, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unknown log source.');
        return;
    }
    if (activeStreams >= MAX_STREAMS) {
        res.writeHead(429, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Too many open log streams.');
        return;
    }

    activeStreams++;
    const args = [...units.flatMap(unit => ['-u', unit]), '-n', '200', '-f', '-o', 'short-iso', '--no-pager'];
    const child = spawn('journalctl', args, { stdio: ['ignore', 'pipe', 'ignore'] });

    res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');

    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
            // Skip the session open/close lines the updater's runuser calls write.
            if (!line || line.includes('pam_unix(runuser')) continue;
            // Skip systemd's per-run bookkeeping for the update timer; real updates still show.
            if (/chat-bot-update\.service: Deactivated successfully\.|(Starting|Finished) chat-bot-update\.service/.test(line)) continue;
            res.write(`data: ${JSON.stringify(tidy(line))}\n\n`);
        }
    });

    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
    let closed = false;
    const cleanup = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        activeStreams--;
        child.kill();
        res.end();
    };
    req.on('close', cleanup);
    child.on('exit', cleanup);
    child.on('error', cleanup);
}
