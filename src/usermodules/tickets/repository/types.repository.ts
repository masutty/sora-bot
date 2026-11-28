import { query, transaction } from "@/database/connection";
import type { TypeRow } from "../types";
import { buildSet, json } from "./sql";

export type TypePatch = Partial<Omit<TypeRow, "id" | "guild_id" | "position">>;
export type NewType = Partial<Omit<TypeRow, "id" | "guild_id" | "position">> & { name: string };

const PATCH_COLUMNS = [
    "name",
    "emoji",
    "description",
    "color",
    "enabled",
    "staff_role_ids",
    "category_id",
    "author_perms",
    "questions",
    "welcome_message",
    "mention_mode",
    "mention_role_ids",
] as const;
const JSON_COLUMNS = ["author_perms", "questions"];

export async function listTypes(guildId: string): Promise<TypeRow[]> {
    const result = await query<TypeRow>(`SELECT * FROM tk_types WHERE guild_id = $1 ORDER BY position, id`, [guildId]);
    return result.rows;
}

export async function getType(id: number): Promise<TypeRow | null> {
    const result = await query<TypeRow>(`SELECT * FROM tk_types WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
}

export async function countTypes(guildId: string): Promise<number> {
    const result = await query<{ count: string }>(`SELECT COUNT(*) AS count FROM tk_types WHERE guild_id = $1`, [guildId]);
    return Number(result.rows[0]?.count ?? 0);
}

/** Inserts at the end of the guild's list. */
export async function insertType(guildId: string, data: NewType): Promise<TypeRow> {
    const result = await query<TypeRow>(
        `INSERT INTO tk_types (guild_id, position, name, emoji, description, color, enabled, staff_role_ids, category_id,
                               author_perms, questions, welcome_message, mention_mode, mention_role_ids)
         VALUES ($1, COALESCE((SELECT MAX(position) + 1 FROM tk_types WHERE guild_id = $1), 0),
                 $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *`,
        [
            guildId,
            data.name,
            data.emoji ?? null,
            data.description ?? null,
            data.color ?? null,
            data.enabled ?? true,
            data.staff_role_ids ?? [],
            data.category_id ?? null,
            json(data.author_perms),
            JSON.stringify(data.questions ?? []),
            data.welcome_message ?? null,
            data.mention_mode ?? "staff",
            data.mention_role_ids ?? [],
        ],
    );
    return result.rows[0] as TypeRow;
}

/** Updates only the defined fields; `null` clears a nullable column. */
export async function updateType(id: number, patch: TypePatch): Promise<TypeRow | null> {
    const built = buildSet<TypeRow>(patch, PATCH_COLUMNS, JSON_COLUMNS, 2);
    if (!built) return getType(id);
    const result = await query<TypeRow>(`UPDATE tk_types SET ${built.sets} WHERE id = $1 RETURNING *`, [id, ...built.params]);
    return result.rows[0] ?? null;
}

/** Deleting a type cascades to panel entries and detaches its tickets. Returns false when it did not exist. */
export async function deleteType(id: number): Promise<boolean> {
    const result = await query(`DELETE FROM tk_types WHERE id = $1`, [id]);
    return (result.rowCount ?? 0) > 0;
}

/** Swaps the type with its neighbour; false when it is already at that edge. Positions are renumbered 0..n-1 first. */
export async function moveType(guildId: string, id: number, direction: -1 | 1): Promise<boolean> {
    return transaction(async (client) => {
        const rows = await client.query<{ id: number }>(`SELECT id FROM tk_types WHERE guild_id = $1 ORDER BY position, id FOR UPDATE`, [
            guildId,
        ]);
        const ids = rows.rows.map((row) => row.id);
        const from = ids.indexOf(id);
        const to = from + direction;
        if (from === -1 || to < 0 || to >= ids.length) return false;
        [ids[from], ids[to]] = [ids[to] as number, ids[from] as number];
        await client.query(
            `UPDATE tk_types t SET position = o.pos FROM (SELECT unnest($1::int[]) AS id, generate_series(0, $2) AS pos) o WHERE t.id = o.id`,
            [ids, ids.length - 1],
        );
        return true;
    });
}

/** Copies a type to the end of the list under `name`; entries and tickets are not copied. */
export async function duplicateType(id: number, name: string): Promise<TypeRow | null> {
    const source = await getType(id);
    if (!source) return null;
    const { id: _id, guild_id, position: _position, ...rest } = source;
    return insertType(guild_id, { ...rest, name });
}
