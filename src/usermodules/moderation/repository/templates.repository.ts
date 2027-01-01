import { query } from "@/database/connection";
import type { WarnTemplate } from "../types";

export async function listTemplates(guildId: string): Promise<WarnTemplate[]> {
    const result = await query<WarnTemplate>(`SELECT number, name, text FROM mod_warn_templates WHERE guild_id = $1 ORDER BY number`, [
        guildId,
    ]);
    return result.rows;
}

/** Adds (`number` null, takes the next free number) or replaces a template. */
export async function saveTemplate(guildId: string, template: { number: number | null; name: string; text: string }): Promise<void> {
    if (template.number === null) {
        // Without the casts PostgreSQL reads $1 as two types and refuses the query.
        await query(
            `INSERT INTO mod_warn_templates (guild_id, number, name, text)
             SELECT $1::text, COALESCE(MAX(number), 0) + 1, $2, $3 FROM mod_warn_templates WHERE guild_id = $1::text`,
            [guildId, template.name, template.text],
        );
        return;
    }
    await query(`UPDATE mod_warn_templates SET name = $3, text = $4 WHERE guild_id = $1 AND number = $2`, [
        guildId,
        template.number,
        template.name,
        template.text,
    ]);
}

export async function deleteTemplate(guildId: string, number: number): Promise<void> {
    await query(`DELETE FROM mod_warn_templates WHERE guild_id = $1 AND number = $2`, [guildId, number]);
}
