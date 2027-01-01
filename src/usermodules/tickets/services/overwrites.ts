import { PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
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
/**
 * No ManageRoles: Discord lets only administrators set it in a channel and refuses the whole channel otherwise. The bot
 * edits the overwrites later (add, remove, transfer) with its server-wide Manage Roles, which nothing here denies.
 */
const BOT_ALLOW = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels, P.ManageMessages];

/** Overwrite of the author: the base bits and every flag, allowed when on and denied when off. */
export function authorOverwrite(userId: string, authorPerms: AuthorPerms): OverwriteSpec {
    return { id: userId, type: "member", ...authorOverwriteBits(authorPerms) };
}

/** Overwrite of an added member: the author's allow bits only, never a deny. */
export function memberOverwrite(userId: string, authorPerms: AuthorPerms): OverwriteSpec {
    return { id: userId, type: "member", allow: authorOverwriteBits(authorPerms).allow, deny: [] };
}

/**
 * Overwrites for the staff roles of a type plus the admin roles, without duplicates or the @everyone role.
 * With `knownRoleIds`, a role that no longer exists in the guild is dropped.
 */
export function staffOverwrites(
    guild: GuildRoles,
    type: Pick<TypeRow, "staff_role_ids"> | null,
    knownRoleIds?: ReadonlySet<string>,
): OverwriteSpec[] {
    const ids = new Set([...effectiveStaffRoles(guild, type), ...guild.admin_role_ids]);
    ids.delete(guild.guild_id);
    return [...ids]
        .filter((id) => !knownRoleIds || knownRoleIds.has(id))
        .map((id) => ({ id, type: "role" as const, allow: [...STAFF_ALLOW], deny: [] }));
}

export interface TicketOverwriteInput {
    guild: GuildRoles;
    type: Pick<TypeRow, "staff_role_ids"> | null;
    authorId: string;
    botId: string;
    /** Already merged (guild + type) author permissions. */
    authorPerms: AuthorPerms;
    /** Roles that exist in the guild; others are dropped. Omit to keep every role. */
    knownRoleIds?: ReadonlySet<string>;
}

/** Full overwrite set of a new ticket channel. */
export function ticketOverwrites(input: TicketOverwriteInput): OverwriteSpec[] {
    const { guild, type, authorId, botId, authorPerms, knownRoleIds } = input;
    return [
        { id: guild.guild_id, type: "role", allow: [], deny: [P.ViewChannel] },
        authorOverwrite(authorId, authorPerms),
        ...staffOverwrites(guild, type, knownRoleIds),
        { id: botId, type: "member", allow: [...BOT_ALLOW], deny: [] },
    ];
}

/**
 * What the bot can allow or deny in a new channel: what it has in the server, as Discord asks, and in the category. A
 * category can give the bot more than the server does, and setting that would refuse the whole channel.
 */
export const settableBits = (inGuild: bigint, inCategory: bigint): bigint =>
    inGuild & P.Administrator ? inCategory | P.Administrator : inGuild & inCategory;

/** Bits of the overwrites the bot can't set: it can only allow or deny what it holds itself. */
export function ungrantableBits(overwrites: readonly OverwriteSpec[], have: bigint): bigint[] {
    if (have & P.Administrator) return [];
    const out = new Set<bigint>();
    for (const o of overwrites) for (const bit of [...o.allow, ...o.deny]) if (!(have & bit)) out.add(bit);
    return [...out];
}

/** Drops every allow and deny bit the bot can't set. `dropped` lists them once each. */
export function limitToBot(overwrites: readonly OverwriteSpec[], have: bigint): { specs: OverwriteSpec[]; dropped: bigint[] } {
    const dropped = ungrantableBits(overwrites, have);
    if (dropped.length === 0) return { specs: [...overwrites], dropped };
    const gone = new Set(dropped);
    const specs = overwrites.map((o) => ({ ...o, allow: o.allow.filter((b) => !gone.has(b)), deny: o.deny.filter((b) => !gone.has(b)) }));
    return { specs, dropped };
}

/** discord.js `permissionOverwrites` payload (0 = role, 1 = member). */
export function toDiscordOverwrites(specs: readonly OverwriteSpec[]) {
    return specs.map((s) => ({ id: s.id, type: s.type === "role" ? (0 as const) : (1 as const), allow: s.allow, deny: s.deny }));
}

/** `permissionOverwrites.edit` options of one spec: `true` per allowed bit, `false` per denied bit. */
export function toEditOptions(spec: Pick<OverwriteSpec, "allow" | "deny">): Record<string, boolean> {
    const options: Record<string, boolean> = {};
    for (const name of new PermissionsBitField(spec.deny).toArray()) options[name] = false;
    for (const name of new PermissionsBitField(spec.allow).toArray()) options[name] = true;
    return options;
}
