import type { AuthorPerms, TypeRow } from "../types";
import { mentionRoleIds } from "../views/ticket.render";
import { mentionWarning, ticketProblems } from "./bot-perms";
import { settableBits, ticketOverwrites } from "./overwrites";

/** Bot permissions in one place, or null when the place can't be found. */
export interface PermProbe {
    have: bigint;
    name: string;
}

/** What the bot-permission predictions need to look up. */
export interface PermProber {
    botId: string;
    /** The bot's permissions in a channel or category. */
    channelPerms(channelId: string): Promise<PermProbe | null>;
    /** The bot's server-wide permissions, used when no category is chosen. */
    guildPerms(): Promise<PermProbe>;
    /** Whether each role can be pinged by anyone; unknown roles are left out. */
    roles(ids: readonly string[]): { id: string; mentionable: boolean }[];
}

export interface TicketTarget {
    guildId: string;
    /** The category the ticket goes to; null for the server itself. */
    categoryId: string | null;
    adminRoleIds: readonly string[];
    staffRoleIds: readonly string[];
    /** The ticket type; null when it is not known yet (the default type is then assumed). */
    type: Pick<TypeRow, "staff_role_ids" | "mention_mode" | "mention_role_ids"> | null;
    authorPerms: AuthorPerms;
}

/** Roles a new ticket pings, from the type (or from a default "staff" type). */
function pinged(target: TicketTarget): string[] {
    const guild = { guild_id: target.guildId, staff_role_ids: [...target.staffRoleIds] };
    const type = target.type ?? { mention_mode: "staff" as const, mention_role_ids: [], staff_role_ids: [] };
    return mentionRoleIds(guild, type);
}

/**
 * Problems a ticket would meet with the bot's current permissions: a missing category, permissions the bot needs or
 * can't set, and roles it can't ping. Empty when all is well. Only warns; opening a ticket never refuses over these.
 */
export async function ticketWarnings(probe: PermProber, target: TicketTarget): Promise<string[]> {
    const out: string[] = [];
    let place: PermProbe | null = null;
    if (target.categoryId) {
        place = await probe.channelPerms(target.categoryId);
        if (!place) out.push(`I can't see <#${target.categoryId}>.`);
    }
    const server = await probe.guildPerms();
    place ??= server;

    const overwrites = ticketOverwrites({
        guild: { guild_id: target.guildId, admin_role_ids: [...target.adminRoleIds], staff_role_ids: [...target.staffRoleIds] },
        type: target.type,
        authorId: "0",
        botId: probe.botId,
        authorPerms: target.authorPerms,
    });
    out.push(...ticketProblems(place.have, overwrites, place.name, settableBits(server.have, place.have)));

    const ids = pinged(target);
    const ping = ids.length > 0 ? mentionWarning(probe.roles(ids), place.have) : null;
    if (ping) out.push(ping);
    return out;
}

/** Mention warning alone, for the mention screen of one type. */
export async function mentionWarnings(probe: PermProber, categoryId: string | null, target: TicketTarget): Promise<string[]> {
    const place = (categoryId ? await probe.channelPerms(categoryId) : null) ?? (await probe.guildPerms());
    const ids = pinged(target);
    const warning = ids.length > 0 ? mentionWarning(probe.roles(ids), place.have) : null;
    return warning ? [warning] : [];
}
