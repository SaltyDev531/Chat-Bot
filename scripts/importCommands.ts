import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { pool } from '../command-storage/database/database.ts';
import { isReservedCommand } from '../src/commandNames.ts';

type Entry =
    | { kind: 'command'; name: string; response: string }
    | { kind: 'alias'; name: string; target: string };

function plainText(markdown: string): string {
    return markdown
        .replace(
            /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
            (_match: string, label: string, url: string) =>
                label === url ? url : `${label}: ${url}`,
        )
        .replace(/\s+/g, ' ')
        .trim();
}

function parseCommands(text: string): Entry[] {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const entries: Entry[] = [];
    const seen = new Set<string>();

    let name: string | undefined;
    let body: string[] = [];

    function finish(): void {
        if (!name) return;

        if (isReservedCommand(name)) {
            throw new Error(`Reserved command name: !${name}`);
        }

        if (seen.has(name)) {
            throw new Error(`Duplicate name in file: !${name}`);
        }

        seen.add(name);

        const rawResponse = body.join('\n').trim();
        const alias = /^<!([a-z0-9_]{1,32})>$/i.exec(rawResponse);

        if (alias) {
            const target = alias[1]!.toLowerCase();

            if (target === name) {
                throw new Error(`!${name} cannot alias itself.`);
            }
            if (isReservedCommand(target)) {
                throw new Error(`!${name} cannot alias built-in command !${target}.`);
            }

            entries.push({ kind: 'alias', name, target });
        } else {
            const response = plainText(rawResponse);

            if (!response || response.length > 400) {
                throw new Error(
                    `!${name}: response must contain 1–400 characters.`,
                );
            }

            entries.push({ kind: 'command', name, response });
        }
    }

    for (const line of lines) {
        const heading = /^!([a-z0-9_]{1,32})\s*$/i.exec(line);

        if (heading) {
            finish();
            name = heading[1]!.toLowerCase();
            body = [];
        } else {
            if (line.startsWith('!')) {
                throw new Error(`Invalid command heading: ${line}`);
            }

            if (name) {
                body.push(line);
            } else if (line.trim()) {
                throw new Error('File must start with a !command heading.');
            }
        }
    }

    finish();

    if (!entries.length) {
        throw new Error('No commands found in the file.');
    }

    return entries;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const file = args.find((arg) => !arg.startsWith('--'));

    if (!file) {
        throw new Error(
            'Usage: pnpm exec tsx scripts/importCommands.ts commands.md [--apply]',
        );
    }

    const entries = parseCommands(await readFile(file, 'utf8'));

    try {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            // Prevent concurrent writes to these tables during the import.
            await client.query(`
                LOCK TABLE commands, command_aliases
                IN SHARE ROW EXCLUSIVE MODE
            `);

            const commandResult = await client.query<{ name: string }>(
                'SELECT name FROM commands',
            );

            const aliasResult = await client.query<{ alias: string }>(
                'SELECT alias FROM command_aliases',
            );

            const commands = new Set(
                commandResult.rows.map((row) => row.name),
            );

            const occupied = new Set([
                ...commands,
                ...aliasResult.rows.map((row) => row.alias),
            ]);

            let addedCommands = 0;
            let addedAliases = 0;
            let skipped = 0;

            // Primary commands first, regardless of file order.
            for (const entry of entries) {
                if (entry.kind !== 'command') continue;

                if (occupied.has(entry.name)) {
                    console.log(`SKIP !${entry.name}: name already exists.`);
                    skipped++;
                    continue;
                }

                console.log(`COMMAND !${entry.name}: ${entry.response}`);

                await client.query(
                    `
                        INSERT INTO commands (name, response, enabled)
                        VALUES ($1, $2, TRUE)
                    `,
                    [entry.name, entry.response],
                );

                commands.add(entry.name);
                occupied.add(entry.name);
                addedCommands++;
            }

            for (const entry of entries) {
                if (entry.kind !== 'alias') continue;

                if (occupied.has(entry.name)) {
                    console.log(`SKIP !${entry.name}: name already exists.`);
                    skipped++;
                    continue;
                }

                if (!commands.has(entry.target)) {
                    console.log(
                        `SKIP !${entry.name}: primary command !${entry.target} not found.`,
                    );
                    skipped++;
                    continue;
                }

                console.log(`ALIAS !${entry.name} -> !${entry.target}`);

                await client.query(
                    `
                        INSERT INTO command_aliases (alias, command_name)
                        VALUES ($1, $2)
                    `,
                    [entry.name, entry.target],
                );

                occupied.add(entry.name);
                addedAliases++;
            }

            await client.query(apply ? 'COMMIT' : 'ROLLBACK');

            console.log(
                `\n${apply ? 'IMPORTED' : 'PREVIEW ONLY — rolled back'}: ` +
                `${addedCommands} commands, ${addedAliases} aliases, ` +
                `${skipped} skipped.`,
            );
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    } finally {
        await pool.end();
    }
}

main().catch((error) => {
    console.error('Import failed:', error);
    process.exitCode = 1;
});
