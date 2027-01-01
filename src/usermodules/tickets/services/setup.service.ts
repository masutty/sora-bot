import { ChannelType, type Guild, type GuildMember, type OverwriteData, OverwriteType, PermissionFlagsBits as P } from "discord.js";
import * as panelRepo from "../repository/panels.repository";
import { settings } from "../settings";
import { type GuildRow, type PanelRow, TicketsError, type TypeRow } from "../types";
import { mergeAuthorPerms } from "./author-perms";
import { formatMissing, joinNames, logChannelMissing, panelChannelMissing, permissionName } from "./bot-perms";
import type { NewType } from "./config.service";
import { type Exists, type LiveType, livePanel, lostWarnings } from "./live";
import type { PanelService } from "./panel.service";
import { type PermProber, ticketWarnings } from "./predict";

export const DEFAULT_PANEL_NAME = "Support";
const CATEGORY_NAME = "Tickets";
const PANEL_CHANNEL_NAME = "open-a-ticket";
const LOG_CHANNEL_NAME = "ticket-logs";

/** Reads for the screens and the setup, so views never read through a repository for these. */
export const setupReads = { listPanels: panelRepo.listPanels, listEntries: panelRepo.listEntries };

/** False only for a server with nothing set: a saved row alone doesn't count, taking a ticket number makes one. */
export function isSetUp(guild: GuildRow, types: readonly TypeRow[], panels: readonly PanelRow[]): boolean {
    return (
        Boolean(guild.default_category_id || guild.log_channel_id) ||
        guild.admin_role_ids.length > 0 ||
        guild.staff_role_ids.length > 0 ||
        types.length > 0 ||
        panels.length > 0
    );
}

/**
 * The panel the setup owns, the one it keeps or moves: a posted one first ("Support", even when its channel is gone,
 * else the oldest still up), else an unposted "Support" left by a run that couldn't post. Null when a new one is needed.
 */
export function defaultPanel(panels: readonly PanelRow[], exists: Exists): PanelRow | null {
    const posted = panels.filter((p) => p.channel_id && p.message_id);
    const up = posted.filter((p) => exists.channel(p.channel_id as string));
    const named = (list: readonly PanelRow[]) => list.find((p) => p.name === DEFAULT_PANEL_NAME);
    return named(posted) ?? up[0] ?? posted[0] ?? named(panels) ?? null;
}

export interface FinishDeps {
    exists: Exists;
    listTypes(guildId: string): Promise<TypeRow[]>;
    insertType(guildId: string, data: NewType): Promise<TypeRow>;
    listPanels(guildId: string): Promise<PanelRow[]>;
    listEntries(panelId: number): Promise<unknown[]>;
    addEntry(panelId: number, typeId: number): Promise<unknown>;
    panels: Pick<PanelService, "createPanel" | "publishPanel">;
}

export type PostedPanel =
    | { ok: true; channelId: string; messageId: string | null }
    /** `postedIn`: where the panel was already posted when moving or updating it failed. */
    | { ok: false; reason: string; postedIn?: string; channelId?: string };

/** Seeds the default type when there is none, then posts the default panel, keeping or moving the one already there. */
export async function postDefaultPanel(deps: FinishDeps, guildId: string, channelId: string | null): Promise<PostedPanel> {
    if ((await deps.listTypes(guildId)).length === 0) {
        await deps.insertType(guildId, {
            name: settings.defaultTypeName,
            emoji: settings.defaultTypeEmoji,
            welcome_message: settings.defaultWelcome,
        });
    }
    const found = defaultPanel(await deps.listPanels(guildId), deps.exists);
    let panel = found && livePanel(found, deps.exists);
    const target = channelId ?? panel?.channel_id ?? null;
    if (!target) return { ok: false, reason: "Run the setup again and pick a channel, or publish one from settings." };
    if (!panel) {
        const created = await deps.panels.createPanel(guildId, DEFAULT_PANEL_NAME, { layout: "classic" });
        if (!created.ok) return { ok: false, reason: created.reason };
        panel = created.panel;
    }
    // Only an empty panel is filled: the types an admin took off a panel stay off.
    if ((await deps.listEntries(panel.id)).length === 0) {
        for (const type of (await deps.listTypes(guildId)).filter((t) => t.enabled)) await deps.addEntry(panel.id, type.id);
    }
    const postedIn = panel.message_id ? (panel.channel_id ?? undefined) : undefined;
    const published = await deps.panels.publishPanel(panel.id, target);
    if (!published.ok) return { ok: false, reason: published.reason, postedIn, channelId: target };
    return { ok: true, channelId: target, messageId: published.panel.message_id };
}

export interface WarningTarget {
    guild: GuildRow;
    types: readonly LiveType[];
    panelChannelId: string | null;
}

/** What the bot can't do with what is set now: posting the panel and the logs, and opening each enabled type. */
export async function setupWarnings(probe: PermProber, { guild, types, panelChannelId }: WarningTarget): Promise<string[]> {
    const out: (string | null)[] = [];
    const channel = async (id: string, missing: (have: bigint) => string[], purpose: string) => {
        const place = await probe.channelPerms(id);
        out.push(place ? formatMissing(missing(place.have), `#${place.name}`, purpose) : `I can't see <#${id}>.`);
    };
    if (panelChannelId) await channel(panelChannelId, panelChannelMissing, "post panels");
    if (guild.log_channel_id) await channel(guild.log_channel_id, logChannelMissing, "post logs");

    const enabled = types.filter((t) => t.enabled);
    for (const type of enabled.length > 0 ? enabled : [null]) {
        if (type) out.push(...lostWarnings(type));
        out.push(
            ...(await ticketWarnings(probe, {
                guildId: guild.guild_id,
                categoryId: type?.category_id ?? guild.default_category_id,
                adminRoleIds: guild.admin_role_ids,
                staffRoleIds: type?.lostStaff ? [] : guild.staff_role_ids,
                type,
                authorPerms: mergeAuthorPerms(guild.author_perms, type?.author_perms),
            })),
        );
    }
    return [...new Set(out.filter((w): w is string => Boolean(w)))];
}

const fetchMe = async (guild: Guild) => guild.members.me ?? (await guild.members.fetchMe());

/** Refuses before anything is made, naming what is missing. */
function need(me: GuildMember, bits: readonly bigint[]): void {
    const missing = bits.filter((bit) => !me.permissions.has(bit)).map(permissionName);
    if (missing.length > 0) {
        const permissions = missing.length === 1 ? "permission" : "permissions";
        throw new TicketsError(`I couldn't create it. Give me the ${joinNames(missing)} ${permissions}, or pick one yourself.`);
    }
}

/** Discord refuses an overwrite with a permission the bot doesn't hold itself. */
const held = (me: GuildMember, bits: readonly bigint[]) => bits.filter((bit) => me.permissions.has(bit));

const BOT_CATEGORY = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels, P.ManageMessages];
const BOT_POSTS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles];
const NO_WRITING = [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
const STAFF_READS = [P.ViewChannel, P.ReadMessageHistory];

const botOverwrite = (me: GuildMember, bits: readonly bigint[]): OverwriteData => ({
    id: me.id,
    type: OverwriteType.Member,
    allow: held(me, bits),
});

/** A category only the bot and server administrators can see. */
export async function createCategory(guild: Guild): Promise<string> {
    const me = await fetchMe(guild);
    // Without View Channel the deny below couldn't be set, and the tickets would be open.
    need(me, [P.ManageChannels, P.ViewChannel]);
    const category = await guild.channels.create({
        name: CATEGORY_NAME,
        type: ChannelType.GuildCategory,
        permissionOverwrites: [{ id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] }, botOverwrite(me, BOT_CATEGORY)],
    });
    return category.id;
}

/** A panel channel only the bot writes in. Outside the category on purpose: that one is private. */
export async function createPanelChannel(guild: Guild): Promise<string> {
    const me = await fetchMe(guild);
    need(me, [P.ManageChannels, P.ViewChannel, P.SendMessages]);
    const channel = await guild.channels.create({
        name: PANEL_CHANNEL_NAME,
        type: ChannelType.GuildText,
        permissionOverwrites: [{ id: guild.id, type: OverwriteType.Role, deny: held(me, NO_WRITING) }, botOverwrite(me, BOT_POSTS)],
    });
    return channel.id;
}

export async function createStaffRole(guild: Guild): Promise<string> {
    const me = await fetchMe(guild);
    need(me, [P.ManageRoles]);
    const role = await guild.roles.create({
        name: `${guild.client.user.displayName}: Ticket staff`,
        // Without this Discord copies everyone's permissions.
        permissions: [],
        hoist: false,
        // Tickets ping this role. Without Mention Everyone the bot can only do that when the role is mentionable.
        mentionable: !me.permissions.has(P.MentionEveryone),
    });
    return role.id;
}

/** A log channel only the bot, the given roles and server administrators can see. */
export async function createLogChannel(guild: Guild, roleIds: readonly string[]): Promise<string> {
    const me = await fetchMe(guild);
    need(me, [P.ManageChannels, P.ViewChannel]);
    const readers = [...new Set(roleIds)].filter((id) => id !== guild.id && guild.roles.cache.has(id));
    const channel = await guild.channels.create({
        name: LOG_CHANNEL_NAME,
        type: ChannelType.GuildText,
        permissionOverwrites: [
            { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
            botOverwrite(me, BOT_POSTS),
            ...readers.map((id) => ({ id, type: OverwriteType.Role, allow: held(me, STAFF_READS) })),
        ],
    });
    return channel.id;
}
