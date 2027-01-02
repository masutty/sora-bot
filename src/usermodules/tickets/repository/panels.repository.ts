import { query, transaction } from "@/database/connection";
import type { PanelEntryRow, PanelRow } from "../types";
import { buildSet } from "./sql";

export type PanelPatch = Partial<Omit<PanelRow, "id" | "guild_id" | "created_at">>;
export type EntryPatch = Partial<Pick<PanelEntryRow, "label" | "emoji" | "style" | "group_key">>;

const PANEL_COLUMNS = [
    "name",
    "layout",
    "title",
    "body",
    "banner_url",
    "thumbnail_url",
    "color",
    "footer",
    "dividers",
    "groups",
    "channel_id",
    "message_id",
    "posted_message",
] as const;
const ENTRY_COLUMNS = ["label", "emoji", "style", "group_key"] as const;

export async function listPanels(guildId: string): Promise<PanelRow[]> {
    const result = await query<PanelRow>(`SELECT * FROM tk_panels WHERE guild_id = $1 ORDER BY id`, [guildId]);
    return result.rows;
}

export async function getPanel(id: number): Promise<PanelRow | null> {
    const result = await query<PanelRow>(`SELECT * FROM tk_panels WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
}

export async function countPanels(guildId: string): Promise<number> {
    const result = await query<{ count: string }>(`SELECT COUNT(*) AS count FROM tk_panels WHERE guild_id = $1`, [guildId]);
    return Number(result.rows[0]?.count ?? 0);
}

export async function insertPanel(guildId: string, name: string, data: PanelPatch = {}): Promise<PanelRow> {
    const result = await query<PanelRow>(
        `INSERT INTO tk_panels (guild_id, name, layout, title, body, banner_url, thumbnail_url, color, footer, dividers, groups)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [
            guildId,
            name,
            data.layout ?? "classic",
            data.title ?? null,
            data.body ?? null,
            data.banner_url ?? null,
            data.thumbnail_url ?? null,
            data.color ?? null,
            data.footer ?? null,
            data.dividers ?? false,
            JSON.stringify(data.groups ?? []),
        ],
    );
    return result.rows[0] as PanelRow;
}

/** Updates only the defined fields; `null` clears a nullable column. */
export async function updatePanel(id: number, patch: PanelPatch): Promise<PanelRow | null> {
    const built = buildSet<PanelRow>(patch, PANEL_COLUMNS, ["groups"], 2);
    if (!built) return getPanel(id);
    const result = await query<PanelRow>(`UPDATE tk_panels SET ${built.sets} WHERE id = $1 RETURNING *`, [id, ...built.params]);
    return result.rows[0] ?? null;
}

/** Entries cascade. Returns false when the panel did not exist. */
export async function deletePanel(id: number): Promise<boolean> {
    const result = await query(`DELETE FROM tk_panels WHERE id = $1`, [id]);
    return (result.rowCount ?? 0) > 0;
}

/** Copies the panel and its entries; the copy is unposted. */
export async function duplicatePanel(id: number, name: string): Promise<PanelRow | null> {
    const source = await getPanel(id);
    if (!source) return null;
    return transaction(async (client) => {
        const created = await client.query<PanelRow>(
            `INSERT INTO tk_panels (guild_id, name, layout, title, body, banner_url, thumbnail_url, color, footer, dividers, groups)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
            [
                source.guild_id,
                name,
                source.layout,
                source.title,
                source.body,
                source.banner_url,
                source.thumbnail_url,
                source.color,
                source.footer,
                source.dividers,
                JSON.stringify(source.groups),
            ],
        );
        const copy = created.rows[0] as PanelRow;
        await client.query(
            `INSERT INTO tk_panel_entries (panel_id, type_id, position, label, emoji, style, group_key)
             SELECT $2, type_id, position, label, emoji, style, group_key FROM tk_panel_entries WHERE panel_id = $1`,
            [id, copy.id],
        );
        return copy;
    });
}

export async function listEntries(panelId: number): Promise<PanelEntryRow[]> {
    const result = await query<PanelEntryRow>(`SELECT * FROM tk_panel_entries WHERE panel_id = $1 ORDER BY position, type_id`, [panelId]);
    return result.rows;
}

/** The entries of every panel of the server. */
export async function listGuildEntries(guildId: string): Promise<PanelEntryRow[]> {
    const result = await query<PanelEntryRow>(
        `SELECT e.* FROM tk_panel_entries e JOIN tk_panels p ON p.id = e.panel_id WHERE p.guild_id = $1 ORDER BY e.panel_id, e.position, e.type_id`,
        [guildId],
    );
    return result.rows;
}

/** Panels that show the type, for `refreshPanelsForType`. */
export async function listPanelsForType(typeId: number): Promise<PanelRow[]> {
    const result = await query<PanelRow>(
        `SELECT p.* FROM tk_panels p JOIN tk_panel_entries e ON e.panel_id = p.id WHERE e.type_id = $1 ORDER BY p.id`,
        [typeId],
    );
    return result.rows;
}

/** Appends the type at the end; a type already on the panel is left untouched. */
export async function addEntry(panelId: number, typeId: number, data: EntryPatch = {}): Promise<PanelEntryRow | null> {
    const result = await query<PanelEntryRow>(
        `INSERT INTO tk_panel_entries (panel_id, type_id, position, label, emoji, style, group_key)
         VALUES ($1, $2, COALESCE((SELECT MAX(position) + 1 FROM tk_panel_entries WHERE panel_id = $1), 0), $3, $4, $5, $6)
         ON CONFLICT (panel_id, type_id) DO NOTHING RETURNING *`,
        [panelId, typeId, data.label ?? null, data.emoji ?? null, data.style ?? null, data.group_key ?? null],
    );
    return result.rows[0] ?? null;
}

export async function updateEntry(panelId: number, typeId: number, patch: EntryPatch): Promise<PanelEntryRow | null> {
    const built = buildSet<PanelEntryRow>(patch, ENTRY_COLUMNS, [], 3);
    if (!built) {
        const current = await query<PanelEntryRow>(`SELECT * FROM tk_panel_entries WHERE panel_id = $1 AND type_id = $2`, [
            panelId,
            typeId,
        ]);
        return current.rows[0] ?? null;
    }
    const result = await query<PanelEntryRow>(
        `UPDATE tk_panel_entries SET ${built.sets} WHERE panel_id = $1 AND type_id = $2 RETURNING *`,
        [panelId, typeId, ...built.params],
    );
    return result.rows[0] ?? null;
}

export async function removeEntry(panelId: number, typeId: number): Promise<boolean> {
    const result = await query(`DELETE FROM tk_panel_entries WHERE panel_id = $1 AND type_id = $2`, [panelId, typeId]);
    return (result.rowCount ?? 0) > 0;
}

/** Swaps the entry with its neighbour; false when it is already at that edge. Positions are renumbered 0..n-1 first. */
export async function moveEntry(panelId: number, typeId: number, direction: -1 | 1): Promise<boolean> {
    return transaction(async (client) => {
        const rows = await client.query<{ type_id: number }>(
            `SELECT type_id FROM tk_panel_entries WHERE panel_id = $1 ORDER BY position, type_id FOR UPDATE`,
            [panelId],
        );
        const ids = rows.rows.map((row) => row.type_id);
        const from = ids.indexOf(typeId);
        const to = from + direction;
        if (from === -1 || to < 0 || to >= ids.length) return false;
        [ids[from], ids[to]] = [ids[to] as number, ids[from] as number];
        await client.query(
            `UPDATE tk_panel_entries e SET position = o.pos
             FROM (SELECT unnest($2::int[]) AS type_id, generate_series(0, $3) AS pos) o
             WHERE e.panel_id = $1 AND e.type_id = o.type_id`,
            [panelId, ids, ids.length - 1],
        );
        return true;
    });
}
