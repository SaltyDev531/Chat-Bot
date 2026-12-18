import { pool } from '../command-storage/database/database.ts';

async function main() {
    try {
        const connection = await pool.query(`
            SELECT
                current_database() AS database,
                current_user AS username
        `);

        console.log('Connected successfully:');
        console.table(connection.rows);

        const commands = await pool.query(`
            SELECT name, response, enabled
            FROM commands
            ORDER BY name
        `);

        console.log('Saved commands:');
        console.table(commands.rows);
    } finally {
        await pool.end();
    }    
}

main().catch((error: unknown) => {
    console.error('Database test failed:', error);
    process.exitCode = 1;
})