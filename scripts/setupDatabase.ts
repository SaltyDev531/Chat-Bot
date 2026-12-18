import { readFile } from 'node:fs/promises';
import { pool } from '../command-storage/database/database.ts';

const sqlPaths = [
    'bootstrap/commands-and-auth.sql',
    'migrations/001_link_infractions.sql',
    'bootstrap/command-usage.sql',
    'migrations/004_twitch_regulars.sql',
    'migrations/005_youtube_auth.sql',
    'migrations/006_twitch_bookmarks.sql',
    'migrations/007_twitch_mod_actions.sql',
    'migrations/008_twitch_mod_action_details.sql',
];

async function setupDatabase(): Promise<void> {
    const statements = await Promise.all(sqlPaths.map(async path => {
        const source = await readFile(new URL(`../command-storage/database/${path}`, import.meta.url), 'utf8');
        const wrapped = /^\s*BEGIN;\s*([\s\S]+?)\s*COMMIT;\s*$/i.exec(source);
        if (!wrapped) throw new Error(`Expected BEGIN and COMMIT around ${path}.`);
        return wrapped[1]!;
    }));

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        try {
            // Serialize fresh installs using this command in the same schema.
            await client.query(`
                SELECT pg_advisory_xact_lock(
                    hashtext('chat-bot:fresh-setup:' || current_database() || ':' || current_schema())
                )
            `);
            const result = await client.query<{
                database: string;
                schema: string | null;
                has_objects: boolean;
                schema_access: boolean | null;
            }>(`
                SELECT current_database() AS database, current_schema() AS schema,
                    EXISTS (
                        SELECT 1 FROM pg_catalog.pg_class AS relation
                        JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                        WHERE namespace.nspname = current_schema()
                            AND relation.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                    ) AS has_objects,
                    has_schema_privilege(current_schema(), 'USAGE')
                        AND has_schema_privilege(current_schema(), 'CREATE') AS schema_access
            `);
            const target = result.rows[0];
            if (!target?.schema) throw new Error('No database schema is selected. Use a new, empty PostgreSQL database.');
            if (target.has_objects) {
                throw new Error(`Refusing to initialize ${target.database}.${target.schema}: the schema is not empty. This command is for a fresh database, not upgrades.`);
            }
            if (!target.schema_access) {
                throw new Error(`The configured login needs USAGE and CREATE on ${target.database}.${target.schema}. Use the owner of a dedicated database.`);
            }

            for (const sql of statements) await client.query(sql);
            await client.query('COMMIT');
            console.log(`Initialized ${target.database}.${target.schema}. No sample commands or credentials were added.`);
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
    } finally {
        client.release();
    }
}

setupDatabase().catch((error: unknown) => {
    console.error('Database setup failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
}).finally(async () => {
    await pool.end();
});
