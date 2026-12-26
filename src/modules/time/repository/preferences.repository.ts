import { query } from "@/database/connection";
import type { DateOrder, Format, Preferences } from "../types";

export const DEFAULTS: Preferences = { zone: null, dateOrder: "dm", formats: ["R", "F"] };

export async function getPreferences(userId: string): Promise<Preferences> {
    const { rows } = await query<{ zone: string | null; date_order: DateOrder; formats: string }>(
        "SELECT zone, date_order, formats FROM tm_preferences WHERE user_id = $1",
        [userId],
    );
    const row = rows[0];
    return row ? { zone: row.zone, dateOrder: row.date_order, formats: [...row.formats] as Format[] } : DEFAULTS;
}

export async function savePreferences(userId: string, { zone, dateOrder, formats }: Preferences): Promise<void> {
    await query(
        `INSERT INTO tm_preferences (user_id, zone, date_order, formats) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET zone = $2, date_order = $3, formats = $4`,
        [userId, zone, dateOrder, formats.join("")],
    );
}
