import { pool } from './database.ts'
import type { AccessToken } from '@twurple/auth';

export interface StoredCommand {
    name: string;
    response: string;
    enabled: boolean;
}

export async function getCommand(
    name: string,
): Promise<StoredCommand | undefined> {
    const result = await pool.query<StoredCommand>(
        `
            SELECT c.name, c.response, c.enabled
            FROM commands AS c
            WHERE c.name = $1
                OR c.name = (
                    SELECT a.command_name
                    FROM command_aliases AS a
                    WHERE a.alias = $1
                )
            ORDER BY (c.name = $1) DESC
            LIMIT 1
        `,
        [name],
    );

    return result.rows[0];
}

export async function addCommand(
    name: string,
    response: string,
): Promise<boolean> {
    const result = await pool.query(
        `
            INSERT INTO commands (name, response)
            VALUES ($1, $2)
            ON CONFLICT (name) DO NOTHING
            RETURNING name
        `,
        [name, response],
    );
    return result.rows.length > 0;
}

export async function editCommand(
    name: string,
    response: string,
): Promise<boolean> {
    const result = await pool.query(
        `
            UPDATE commands
            SET response = $2,
                updated_at = NOW()
            WHERE name = $1
            RETURNING name
        `,
        [name, response],
    );

    return result.rows.length > 0;
}

export async function deleteCommand(name: string): Promise<boolean> {
    const result = await pool.query(
        `
            DELETE FROM commands
            WHERE name = $1
            RETURNING name
        `,
        [name],
    );

    return result.rows.length > 0;
}

export async function setCommandEnabled(
    name: string,
    enabled: boolean,
): Promise<boolean> {
    const result = await pool.query(
        `
            UPDATE commands
            SET enabled = $2,
                updated_at = NOW()
            WHERE name = $1
            RETURNING name
        `,
        [name, enabled],
    );

    return result.rows.length > 0;
}

export async function getAliasTarget(
    alias: string,
): Promise<string | undefined> {
    const result = await pool.query<{ command_name: string}>(
        `
            SELECT command_name
            FROM command_aliases
            WHERE alias = $1
        `,
        [alias],
    );

    return result.rows[0]?.command_name;
}

export async function addAlias(
    alias: string,
    commandName: string,
): Promise<boolean> {
    const result = await pool.query(
        `
            INSERT INTO command_aliases (alias, command_name)
            VALUES ($1, $2)
            ON CONFLICT (alias) DO NOTHING
            RETURNING alias
        `,
        [alias, commandName],
    );

    return result.rows.length > 0;
}

export async function deleteAlias(alias: string): Promise<boolean> {
    const result = await pool.query(
        `
            DELETE FROM command_aliases
            WHERE alias = $1
            RETURNING alias
        `,
        [alias]
    );

    return result.rows.length > 0;
}

export async function loadTwitchToken(
    clientId: string,
    botUsername: string,
): Promise<AccessToken | undefined> {
    const result = await pool.query<{ token_data: AccessToken }>(
        `
            SELECT token_data
            FROM twitch_auth_tokens
            WHERE client_id = $1
              AND bot_username = $2
        `,
        [clientId, botUsername.toLowerCase()],
    );

    return result.rows[0]?.token_data;
}

export async function saveTwitchToken(
    clientId: string,
    botUsername: string,
    userId: string,
    tokenData: AccessToken,
): Promise<void> {
    await pool.query(
        `
            INSERT INTO twitch_auth_tokens (
                client_id,
                bot_username,
                twitch_user_id,
                token_data
            )
            VALUES ($1, $2, $3, $4::jsonb)
            ON CONFLICT (client_id, bot_username)
            DO UPDATE SET
                twitch_user_id = EXCLUDED.twitch_user_id,
                token_data = EXCLUDED.token_data,
                updated_at = NOW()
        `,
        [
            clientId,
            botUsername.toLowerCase(),
            userId,
            JSON.stringify(tokenData),
        ],
    );
}
export async function listEnabledCommandNames(): Promise<string[]> {
    const result = await pool.query<{ name: string }>('SELECT name FROM commands WHERE enabled ORDER BY name');
    return result.rows.map(row => row.name);
}
