import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;
// SET THESE VARIABLES IN .env
const requiredVariables = [
    'PGHOST',
    'PGPORT',
    'PGDATABASE',
    'PGUSER',
    'PGPASSWORD',
] as const;

for (const name of requiredVariables) {
    if (!process.env[name]) {
        throw new Error(`Missing environment variable: ${name}`);
    }
}

export const pool = new Pool({
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000
});

pool.on('error', (error: Error) =>{
    console.error('Unexpected PostgreSQL pool error: ', error);
});
