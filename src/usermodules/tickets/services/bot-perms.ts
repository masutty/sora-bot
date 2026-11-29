import { PermissionFlagsBits } from "discord.js";
import { type OverwriteSpec, ungrantableBits } from "./overwrites";

const P = PermissionFlagsBits;

const NAMES = new Map<bigint, string>(Object.entries(P).map(([key, bit]) => [bit, key.replace(/([a-z0-9])([A-Z])/g, "$1 $2")]));

/** Readable name of one permission bit, e.g. "Manage Channels". */
export function permissionName(bit: bigint): string {
    return NAMES.get(bit) ?? `permission ${bit}`;
}

function missingNames(have: bigint, required: readonly bigint[]): string[] {
    if (have & P.Administrator) return [];
    return required.filter((bit) => !(have & bit)).map(permissionName);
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

export function joinNames(names: readonly string[]): string {
    const bold = names.map((n) => `**${n}**`);
    if (bold.length <= 2) return bold.join(" and ");
    return `${bold.slice(0, -1).join(", ")}, and ${bold[bold.length - 1]}`;
}

/** "I need **Manage Channels** and **Attach Files** in **Tickets** to open tickets." Null when nothing is missing. */
export function formatMissing(names: readonly string[], where: string, purpose: string): string | null {
    if (names.length === 0) return null;
    return `I need ${joinNames(names)} in **${where}** to ${purpose}.`;
}

/** Bits the bot needs to create a ticket channel and set its overwrites at all. */
const CREATE_BITS = [P.ManageChannels, P.ManageRoles];

/**
 * What goes wrong when a ticket opens where the bot holds `have`: the permissions it can't work without, and the
 * overwrite bits it can't set (tickets skip those). Empty when nothing is wrong. Opening never refuses over these.
 */
export function ticketProblems(have: bigint, overwrites: readonly OverwriteSpec[], where: string): string[] {
    const out: string[] = [];
    const need = formatMissing(missingNames(have, CREATE_BITS), where, "open tickets");
    if (need) out.push(need);
    const skipped = ungrantableBits(overwrites, have)
        .filter((bit) => !CREATE_BITS.includes(bit))
        .map(permissionName);
    if (skipped.length > 0)
        out.push(`I can't set ${joinNames(skipped)} in **${where}**, so tickets skip ${skipped.length === 1 ? "it" : "them"}.`);
    return out;
}
