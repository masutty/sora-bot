import { query } from "@/database/connection";
import { type Configs, defaultConfig, type Kind, type MessageConfig, type MessagePatch, type Style } from "../types";

interface MessageRow {
    kind: Kind;
    enabled: boolean;
    channel_id: string | null;
    style: Style;
    template: string | null;
    accent_color: number | null;
    show_avatar: boolean;
    image_url: string | null;
}

const COLUMNS: Record<keyof MessagePatch, string> = {
    enabled: "enabled",
    channelId: "channel_id",
    style: "style",
    template: "template",
    accentColor: "accent_color",
    showAvatar: "show_avatar",
    imageUrl: "image_url",
};

const toConfig = (row: MessageRow): MessageConfig => ({
    kind: row.kind,
    enabled: row.enabled,
    channelId: row.channel_id,
    style: row.style,
    template: row.template,
    accentColor: row.accent_color,
    showAvatar: row.show_avatar,
    imageUrl: row.image_url,
});

export async function getMessage(guildId: string, kind: Kind): Promise<MessageConfig> {
    const { rows } = await query<MessageRow>(`SELECT * FROM wg_messages WHERE guild_id = $1 AND kind = $2`, [guildId, kind]);
    return rows[0] ? toConfig(rows[0]) : defaultConfig(kind);
}

export async function getMessages(guildId: string): Promise<Configs> {
    const { rows } = await query<MessageRow>(`SELECT * FROM wg_messages WHERE guild_id = $1`, [guildId]);
    const configs: Configs = { welcome: defaultConfig("welcome"), goodbye: defaultConfig("goodbye") };
    for (const row of rows) configs[row.kind] = toConfig(row);
    return configs;
}

/** Writes only the fields in `patch`, so two menus open at once don't undo each other. */
export async function saveMessage(guildId: string, kind: Kind, patch: MessagePatch): Promise<MessageConfig> {
    const keys = (Object.keys(patch) as Array<keyof MessagePatch>).filter((key) => patch[key] !== undefined);
    if (keys.length === 0) return getMessage(guildId, kind);
    const columns = keys.map((key) => COLUMNS[key]);
    const { rows } = await query<MessageRow>(
        `INSERT INTO wg_messages (guild_id, kind, ${columns.join(", ")})
         VALUES ($1, $2, ${columns.map((_, i) => `$${i + 3}`).join(", ")})
         ON CONFLICT (guild_id, kind) DO UPDATE SET ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(", ")}
         RETURNING *`,
        [guildId, kind, ...keys.map((key) => patch[key])],
    );
    return toConfig(rows[0]);
}

/** Only with a channel: the check is in the statement, so a channel deleted meanwhile can't leave it on. */
export async function turnOn(guildId: string, kind: Kind): Promise<boolean> {
    const { rowCount } = await query(`UPDATE wg_messages SET enabled = TRUE WHERE guild_id = $1 AND kind = $2 AND channel_id IS NOT NULL`, [
        guildId,
        kind,
    ]);
    return (rowCount ?? 0) > 0;
}

/** Gives it the channel, but only while its channel is still `replacing` (none, or one that was deleted). */
export async function fillChannel(guildId: string, kind: Kind, channelId: string, replacing: string | null): Promise<boolean> {
    const { rowCount } = await query(
        `INSERT INTO wg_messages (guild_id, kind, channel_id) VALUES ($1, $2, $3)
         ON CONFLICT (guild_id, kind) DO UPDATE SET channel_id = EXCLUDED.channel_id
         WHERE wg_messages.channel_id IS NOT DISTINCT FROM $4`,
        [guildId, kind, channelId, replacing],
    );
    return (rowCount ?? 0) > 0;
}

export async function clearChannel(guildId: string, channelId: string): Promise<void> {
    await query(`UPDATE wg_messages SET channel_id = NULL, enabled = FALSE WHERE guild_id = $1 AND channel_id = $2`, [guildId, channelId]);
}
