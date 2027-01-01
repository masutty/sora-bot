import { query } from "@/database/connection";
import type { GuildRow, LogEvent } from "../types";
import { buildSet } from "./sql";

export type GuildPatch = Partial<Omit<GuildRow, "guild_id" | "next_number" | "created_at">>;

const PATCH_COLUMNS = [
    "default_category_id",
    "log_channel_id",
    "admin_role_ids",
    "staff_role_ids",
    "max_open_per_user",
    "author_can_close",
    "author_perms",
    "log_events",
    "dm_transcript",
] as const;

const DEFAULT_LOG_EVENTS: LogEvent[] = ["open", "claim", "unclaim", "takeover", "members", "transfer", "close"];

export function defaultGuild(guildId: string): GuildRow {
    return {
        guild_id: guildId,
        default_category_id: null,
        log_channel_id: null,
        admin_role_ids: [],
        staff_role_ids: [],
        max_open_per_user: 1,
        author_can_close: true,
        author_perms: {},
        log_events: [...DEFAULT_LOG_EVENTS],
        dm_transcript: false,
        next_number: 1,
        created_at: new Date(0),
    };
}

/** The guild's settings, or the defaults when it never configured tickets. */
export async function getGuild(guildId: string): Promise<GuildRow> {
    const result = await query<GuildRow>(`SELECT * FROM tk_guilds WHERE guild_id = $1`, [guildId]);
    return result.rows[0] ?? defaultGuild(guildId);
}

/** Every role that is ticket staff here: Ticket Admins, server staff, and the staff of each type, turned off or not. */
export async function listStaffRoleIds(guildId: string): Promise<string[]> {
    const result = await query<{ role_id: string }>(
        `SELECT unnest(admin_role_ids || staff_role_ids) AS role_id FROM tk_guilds WHERE guild_id = $1
         UNION SELECT unnest(staff_role_ids) FROM tk_types WHERE guild_id = $1`,
        [guildId],
    );
    return result.rows.map((row) => row.role_id);
}

/** True once a row exists, i.e. an admin saved settings or ran setup. */
export async function isGuildConfigured(guildId: string): Promise<boolean> {
    const result = await query(`SELECT 1 FROM tk_guilds WHERE guild_id = $1`, [guildId]);
    return result.rows.length > 0;
}

/** Upserts only the columns present in `patch`; `null` clears a column, `undefined` is skipped. */
export async function upsertGuild(guildId: string, patch: GuildPatch): Promise<GuildRow> {
    const built = buildSet<GuildRow>(patch, PATCH_COLUMNS, ["author_perms"], 2);
    if (!built) {
        await query(`INSERT INTO tk_guilds (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING`, [guildId]);
        return getGuild(guildId);
    }
    const columns = PATCH_COLUMNS.filter((column) => patch[column] !== undefined);
    const placeholders = columns.map((_, i) => `$${i + 2}`).join(", ");
    const result = await query<GuildRow>(
        `INSERT INTO tk_guilds (guild_id, ${columns.join(", ")}) VALUES ($1, ${placeholders})
         ON CONFLICT (guild_id) DO UPDATE SET ${built.sets} RETURNING *`,
        [guildId, ...built.params],
    );
    return result.rows[0] as GuildRow;
}

/** Atomically takes the next ticket number for the guild; numbers are never reused. */
export async function allocateNumber(guildId: string): Promise<number> {
    await query(`INSERT INTO tk_guilds (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING`, [guildId]);
    const result = await query<{ number: number }>(
        `UPDATE tk_guilds SET next_number = next_number + 1 WHERE guild_id = $1 RETURNING next_number - 1 AS number`,
        [guildId],
    );
    return (result.rows[0] as { number: number }).number;
}
