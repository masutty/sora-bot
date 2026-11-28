import { PermissionFlagsBits as P } from "discord.js";
import type { AuthorPerms, GuildRow, TypeRow } from "../types";
import { effectiveStaffRoles } from "./access";
import { authorOverwriteBits } from "./author-perms";

export interface OverwriteSpec {
    id: string;
    type: "role" | "member";
    allow: bigint[];
    deny: bigint[];
}

type GuildRoles = Pick<GuildRow, "guild_id" | "admin_role_ids" | "staff_role_ids">;

const STAFF_ALLOW = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.AddReactions];
const BOT_ALLOW = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels, P.ManageMessages];

/** Overwrite for the author or an added member. */
export function memberOverwrite(userId: string, authorPerms: AuthorPerms): OverwriteSpec {
    return { id: userId, type: "member", ...authorOverwriteBits(authorPerms) };
}

/** Overwrites for the staff roles of a type plus the admin roles, without duplicates or the @everyone role. */
export function staffOverwrites(guild: GuildRoles, type: Pick<TypeRow, "staff_role_ids"> | null): OverwriteSpec[] {
    const ids = new Set([...effectiveStaffRoles(guild, type), ...guild.admin_role_ids]);
    ids.delete(guild.guild_id);
    return [...ids].map((id) => ({ id, type: "role" as const, allow: [...STAFF_ALLOW], deny: [] }));
}

export interface TicketOverwriteInput {
    guild: GuildRoles;
    type: Pick<TypeRow, "staff_role_ids"> | null;
    authorId: string;
    botId: string;
    /** Already merged (guild + type) author permissions. */
    authorPerms: AuthorPerms;
}

/** Full overwrite set of a new ticket channel. */
export function ticketOverwrites(input: TicketOverwriteInput): OverwriteSpec[] {
    const { guild, type, authorId, botId, authorPerms } = input;
    return [
        { id: guild.guild_id, type: "role", allow: [], deny: [P.ViewChannel] },
        memberOverwrite(authorId, authorPerms),
        ...staffOverwrites(guild, type),
        { id: botId, type: "member", allow: [...BOT_ALLOW], deny: [] },
    ];
}

/** discord.js `permissionOverwrites` payload (0 = role, 1 = member). */
export function toDiscordOverwrites(specs: readonly OverwriteSpec[]) {
    return specs.map((s) => ({ id: s.id, type: s.type === "role" ? (0 as const) : (1 as const), allow: s.allow, deny: s.deny }));
}
