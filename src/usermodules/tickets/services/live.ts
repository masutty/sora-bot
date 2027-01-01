import type { Guild } from "discord.js";
import type { GuildRow, PanelRow, TypeRow } from "../types";

/** Whether a saved channel or role is still in the server. */
export interface Exists {
    channel(id: string): boolean;
    role(id: string): boolean;
}

/** An unavailable server has empty caches, so everything counts as still there. */
export const existsIn = (guild: Guild): Exists => ({
    channel: (id) => !guild.available || guild.channels.cache.has(id),
    role: (id) => !guild.available || guild.roles.cache.has(id),
});

// What was deleted in Discord reads as not set. These are copies for the screens: nothing stored changes.

const channel = (id: string | null, exists: Exists) => (id && exists.channel(id) ? id : null);
const roles = (ids: readonly string[], exists: Exists) => ids.filter((id) => exists.role(id));

export const liveGuild = (guild: GuildRow, exists: Exists): GuildRow => ({
    ...guild,
    default_category_id: channel(guild.default_category_id, exists),
    log_channel_id: channel(guild.log_channel_id, exists),
    admin_role_ids: roles(guild.admin_role_ids, exists),
    staff_role_ids: roles(guild.staff_role_ids, exists),
});

/** A type as the screens see it: `lostStaff` marks staff roles of its own that were all deleted. */
export type LiveType = TypeRow & { lostStaff?: boolean };

export function liveType(type: TypeRow, exists: Exists): LiveType {
    const category_id = channel(type.category_id, exists);
    const staff_role_ids = roles(type.staff_role_ids, exists);
    return {
        ...type,
        category_id,
        staff_role_ids,
        mention_role_ids: roles(type.mention_role_ids, exists),
        lostStaff: type.staff_role_ids.length > 0 && staff_role_ids.length === 0,
    };
}

/** A deleted category falls back to the server's. Staff doesn't fall back: general staff could then read a private type. */
export function lostWarnings(type: LiveType): string[] {
    const out: string[] = [];
    if (type.lostStaff) out.push(`**${type.name}**: its staff roles were deleted, so only Ticket Admins can answer.`);
    return out;
}

/** A panel whose channel is gone is not posted anywhere. */
export const livePanel = (panel: PanelRow, exists: Exists): PanelRow =>
    panel.channel_id && !exists.channel(panel.channel_id) ? { ...panel, channel_id: null, message_id: null } : panel;
