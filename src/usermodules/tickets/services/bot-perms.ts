import { PermissionFlagsBits } from "discord.js";
import type { OverwriteSpec } from "./overwrites";

const P = PermissionFlagsBits;

const NAMES = new Map<bigint, string>(Object.entries(P).map(([key, bit]) => [bit, key.replace(/([a-z0-9])([A-Z])/g, "$1 $2")]));

/** Readable name of one permission bit, e.g. "Manage Channels". */
export function permissionName(bit: bigint): string {
    return NAMES.get(bit) ?? `permission ${bit}`;
}

/** Bits the bot must hold to create a channel with these overwrites: every bit allowed or denied, plus ManageChannels and ManageRoles. */
export function requiredBits(overwrites: readonly OverwriteSpec[]): bigint[] {
    const set = new Set<bigint>([P.ManageChannels, P.ManageRoles]);
    for (const o of overwrites) for (const bit of [...o.allow, ...o.deny]) set.add(bit);
    return [...set];
}

function missingNames(have: bigint, required: readonly bigint[]): string[] {
    if (have & P.Administrator) return [];
    return required.filter((bit) => !(have & bit)).map(permissionName);
}

/** Readable names of the permissions the bot lacks to open a ticket with these overwrites. */
export function missingPerms(have: bigint, overwrites: readonly OverwriteSpec[]): string[] {
    return missingNames(have, requiredBits(overwrites));
}

export const PANEL_CHANNEL_BITS = [P.ViewChannel, P.SendMessages, P.EmbedLinks];
export const LOG_CHANNEL_BITS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles];

export const panelChannelMissing = (have: bigint) => missingNames(have, PANEL_CHANNEL_BITS);
export const logChannelMissing = (have: bigint) => missingNames(have, LOG_CHANNEL_BITS);

/** Warning for non-mentionable roles that would be pinged while the bot lacks MentionEveryone, or null. */
export function mentionWarning(roles: readonly { id: string; mentionable: boolean }[], have: bigint): string | null {
    if (have & (P.Administrator | P.MentionEveryone)) return null;
    const blocked = roles.filter((r) => !r.mentionable);
    if (blocked.length === 0) return null;
    return `I can't ping ${blocked.map((r) => `<@&${r.id}>`).join(", ")} without **${permissionName(P.MentionEveryone)}**.`;
}

function joinNames(names: readonly string[]): string {
    const bold = names.map((n) => `**${n}**`);
    if (bold.length <= 2) return bold.join(" and ");
    return `${bold.slice(0, -1).join(", ")}, and ${bold[bold.length - 1]}`;
}

/** "I need **Manage Channels** and **Attach Files** in **Tickets** to open tickets." Null when nothing is missing. */
export function formatMissing(names: readonly string[], where: string, purpose: string): string | null {
    if (names.length === 0) return null;
    return `I need ${joinNames(names)} in **${where}** to ${purpose}.`;
}
