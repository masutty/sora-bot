import {
    ChannelType,
    ContainerBuilder,
    type Guild,
    type MessageCreateOptions,
    MessageFlags,
    PermissionFlagsBits,
    type TextChannel,
} from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { encrypt } from "@/utils/crypto";
import { Logger } from "@/utils/logging";
import { isFlagEnabled } from "../repository/flags.repository";
import { getOrCreateGuildConfig } from "../repository/guilds.repository";
import { insertMemberLog } from "../repository/member-log.repository";
import {
    ensureUser,
    getMacroChannelByUserId,
    getUserByDiscordId,
    linkMacroChannel,
    lookupChannel,
    registerChannel,
    replaceMacroWebhook,
    unregisterChannelByUserId,
} from "../repository/users.repository";
import { BiomeHuntError, type UserRow } from "../types";
import { type WebhookDmReason, webhookDm } from "../views/webhook.view";
import { missingPermissions } from "./channel-scan.service";
import { ensureFlower } from "./flower.service";
import { isChannelGone, MEMBER_ACCESS } from "./macro-channel.service";

const logger = new Logger("biomehunt.services.channel-link");

/** What happens to the channel a member is moved out of. */
export type OldChannelAction = "message" | "nothing" | "delete";

export type LinkWebhook =
    /** One the channel already has. `url` is null when Discord doesn't show it. */
    | { use: "existing"; id: string; url: string | null }
    /** The one from the member's current channel, moved here: their macro needs no change. */
    | { use: "moved" }
    | { use: "new"; dm: boolean };

export interface LinkRequest {
    channelId: string;
    memberId: string;
    webhook: LinkWebhook;
    /** Set once the admin agreed to move a member who already has a macro channel. */
    move: OldChannelAction | null;
}

export interface LinkResult {
    channelId: string;
    memberId: string;
    /** They keep a webhook another bot made: Discord deletes it when that bot leaves the server. */
    foreign: boolean;
    /** What the member has to know about their webhook. */
    webhook: "same" | "sent" | "dmFailed" | "notSent";
    /** The new webhook's URL, when they didn't get it by DM. */
    url: string | null;
    /** The old channel, when what was asked for it failed. */
    oldFailed: { channelId: string; action: OldChannelAction } | null;
    /** They can't see the channel, and the bot couldn't change that. */
    noAccess: boolean;
}

interface CurrentLink {
    channelId: string;
    webhookId: string;
    /** As stored: encrypted, or null when unknown. */
    encryptedUrl: string | null;
}

/** The database and Discord calls, injected so tests use neither. */
export interface LinkDeps {
    server: { id: string; name: string };
    /** Why the channel can't be linked right now, or null. */
    channelProblem(channelId: string): string | null;
    /** Why this admin may not hand out the channel, or null. Read now, from Discord. */
    adminProblem(channelId: string): Promise<string | null>;
    ensureUser(memberId: string): Promise<UserRow>;
    /** The member's macro channel, or null when they have none or it was deleted. */
    currentLink(user: UserRow): Promise<CurrentLink | null>;
    createWebhook(channelId: string, user: UserRow): Promise<{ id: string; url: string }>;
    moveWebhook(webhookId: string, channelId: string): Promise<void>;
    deleteWebhook(webhookId: string): Promise<void>;
    save(userId: number, channelId: string, webhookId: string, encryptedUrl: string | null): Promise<void>;
    /** Changes only the webhook of the channel they have. `false` when it changed meanwhile. */
    saveWebhook(userId: number, old: { channelId: string; webhookId: string }, webhookId: string, encryptedUrl: string): Promise<boolean>;
    /** Lets the member see and use the channel. `false` when they still can't. */
    giveAccess(memberId: string, channelId: string): Promise<boolean>;
    /** Points the find reader at the new channel, and away from the member's old one. */
    track(userId: number, channelId: string, webhookId: string): void;
    encrypt(text: string): string;
    dm(memberId: string, message: MessageCreateOptions): Promise<void>;
    /** Tells the member in their old channel where they were moved to. */
    postMoved(oldChannelId: string, memberId: string, channelId: string, sameWebhook: boolean): Promise<void>;
    deleteChannel(channelId: string): Promise<void>;
    log(memberId: string): Promise<void>;
}

const UNIQUE_VIOLATION = "23505";

/** Turns the errors an admin can fix into a message, and keeps the rest as they are. */
function explain(err: unknown, channels: string[]): Error {
    const code = (err as { code?: unknown } | null)?.code;
    const where = channels.map((id) => `<#${id}>`).join(" and ");
    if (code === 50013 || code === 50001) return new BiomeHuntError(`I need **View Channel** and **Manage Webhooks** in ${where}.`);
    if (code === 30007)
        return new BiomeHuntError(`<#${channels.at(-1)}> already has the maximum of 15 webhooks. Delete one and try again.`);
    if (code === 10015) return new BiomeHuntError("Their old webhook no longer exists. Give them a new one instead.");
    if (code === UNIQUE_VIOLATION) return new BiomeHuntError(`<#${channels.at(-1)}> was just linked to another member.`);
    return err instanceof Error ? err : new Error(String(err));
}

/**
 * Makes an existing channel a member's macro channel. The channel keeps its name, and its permissions but for the member's own access.
 * The old channel is only touched after the new link is saved; when anything before that fails, the
 * webhook goes back and the member keeps what they had.
 */
export async function linkChannel(request: LinkRequest, deps: LinkDeps): Promise<LinkResult> {
    const { channelId, memberId } = request;
    const problem = deps.channelProblem(channelId);
    if (problem) throw new BiomeHuntError(problem);
    const refused = await deps.adminProblem(channelId);
    if (refused) throw new BiomeHuntError(refused);

    const user = await deps.ensureUser(memberId);
    const old = await deps.currentLink(user);
    if (old && !request.move) throw new BiomeHuntError(`<@${memberId}> already has a macro channel, <#${old.channelId}>.`);

    let webhook: { id: string; encryptedUrl: string | null };
    let created: { id: string; url: string } | null = null;
    const { webhook: wanted } = request;
    if (wanted.use === "existing") {
        webhook = { id: wanted.id, encryptedUrl: wanted.url === null ? null : deps.encrypt(wanted.url) };
    } else if (wanted.use === "moved") {
        if (!old) throw new BiomeHuntError(`<@${memberId}> no longer has a macro channel, so there is no webhook to move.`);
        await deps.moveWebhook(old.webhookId, channelId).catch((err) => {
            throw explain(err, [old.channelId, channelId]);
        });
        webhook = { id: old.webhookId, encryptedUrl: old.encryptedUrl };
    } else {
        created = await deps.createWebhook(channelId, user).catch((err) => {
            throw explain(err, [channelId]);
        });
        webhook = { id: created.id, encryptedUrl: deps.encrypt(created.url) };
    }

    try {
        await deps.save(user.id, channelId, webhook.id, webhook.encryptedUrl);
    } catch (err) {
        const undo = created
            ? deps.deleteWebhook(created.id)
            : wanted.use === "moved" && old && deps.moveWebhook(webhook.id, old.channelId);
        if (undo) await undo.catch((e) => logger.error(e instanceof Error ? e : new Error(String(e)), { webhookId: webhook.id }));
        throw explain(err, [channelId]);
    }
    // From here on the member is linked: nothing below may fail the whole thing.
    deps.track(user.id, channelId, webhook.id);
    await deps.log(memberId);
    const noAccess = !(await deps.giveAccess(memberId, channelId));

    let told: LinkResult["webhook"] = "same";
    if (created && wanted.use === "new")
        told = wanted.dm ? await sendWebhook(old ? "moved" : "linked", user, channelId, created.url, deps) : "notSent";

    let oldFailed: LinkResult["oldFailed"] = null;
    if (old && request.move && request.move !== "nothing") {
        const act =
            request.move === "delete"
                ? deps.deleteChannel(old.channelId)
                : deps.postMoved(old.channelId, memberId, channelId, wanted.use === "moved");
        const action = request.move;
        await act.catch((err) => {
            logger.warn(`Could not ${action} in the old macro channel ${old.channelId}`, { error: String(err) });
            oldFailed = { channelId: old.channelId, action };
        });
    }
    return {
        channelId,
        memberId,
        foreign: webhook.encryptedUrl === null,
        webhook: told,
        url: told === "sent" ? null : (created?.url ?? null),
        oldFailed,
        noAccess,
    };
}

function sendWebhook(reason: WebhookDmReason, user: UserRow, channelId: string, url: string, deps: LinkDeps): Promise<"sent" | "dmFailed"> {
    return deps.dm(user.discord_user_id, webhookDm(reason, deps.server, { userId: user.id, channelId, url })).then(
        () => "sent" as const,
        () => "dmFailed" as const,
    );
}

/** Gives a linked member a webhook of ours, in the same channel. The other bot's stays there, but its posts stop counting. */
export async function replaceWebhook(memberId: string, channelId: string, deps: LinkDeps): Promise<LinkResult> {
    const user = await deps.ensureUser(memberId);
    const link = await deps.currentLink(user);
    const moved = () => new BiomeHuntError(`<#${channelId}> is no longer <@${memberId}>'s macro channel.`);
    if (link?.channelId !== channelId) throw moved();
    const created = await deps.createWebhook(channelId, user).catch((err) => {
        throw explain(err, [channelId]);
    });
    try {
        if (!(await deps.saveWebhook(user.id, link, created.id, deps.encrypt(created.url)))) throw moved();
    } catch (err) {
        await deps.deleteWebhook(created.id).catch((e) => logger.error(e instanceof Error ? e : new Error(String(e))));
        throw err;
    }
    deps.track(user.id, channelId, created.id);
    const webhook = await sendWebhook("replaced", user, channelId, created.url, deps);
    return { channelId, memberId, foreign: false, webhook, url: webhook === "sent" ? null : created.url, oldFailed: null, noAccess: false };
}

/** "foreign": another bot made it, so it goes away with that bot. "gone": it was deleted, so it can't be moved. */
export type CurrentWebhook = "ours" | "foreign" | "gone";

/** The webhook of the member's macro channel. */
export async function currentWebhook(guild: Guild, memberId: string): Promise<CurrentWebhook> {
    const user = await getUserByDiscordId(guild.id, memberId);
    const row = user ? await getMacroChannelByUserId(user.id) : null;
    if (!row) return "gone";
    const found = row.webhook_url === null ? "foreign" : "ours";
    return guild.client.fetchWebhook(row.webhook_id).then(
        () => found,
        // Anything else (no permission, an outage) is told when the move is tried.
        (err: { code?: unknown }) => (err?.code === 10015 ? "gone" : found),
    );
}

/**
 * Linking gives a member access to the channel, and unlinking can delete it. A staff role of the bot must not become
 * a way to do that in a channel Discord wouldn't let its holder manage.
 */
export async function adminChannelProblem(guild: Guild, adminId: string, channelId: string): Promise<string | null> {
    const channel = guild.channels.cache.get(channelId);
    const admin = await guild.members.fetch({ user: adminId, force: true }).catch(() => null);
    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels];
    if (channel && admin && channel.permissionsFor(admin).has(needed)) return null;
    return `You need **View Channel** and **Manage Channels** in <#${channelId}> to link it.`;
}

async function ensureMember(guild: Guild, memberId: string): Promise<UserRow> {
    await getOrCreateGuildConfig(guild.id);
    return ensureUser(guild.id, memberId);
}

export function defaultLinkDeps(client: BotClient, guild: Guild, adminId: string): LinkDeps {
    const textChannel = async (channelId: string): Promise<TextChannel> => {
        const channel = await guild.channels.fetch(channelId);
        if (channel?.type !== ChannelType.GuildText) throw new BiomeHuntError("Pick a text channel.");
        return channel;
    };
    return {
        server: guild,
        channelProblem: (channelId) => {
            const channel = guild.channels.cache.get(channelId);
            if (channel?.type !== ChannelType.GuildText) return "That channel no longer exists.";
            if (lookupChannel(channelId)) return `<#${channelId}> is already someone's macro channel.`;
            const missing = missingPermissions(guild, channel);
            return missing.length > 0 ? `I need ${missing.map((p) => `**${p}**`).join(" and ")} in <#${channelId}>.` : null;
        },
        adminProblem: (channelId) => adminChannelProblem(guild, adminId, channelId),
        ensureUser: (memberId) => ensureMember(guild, memberId),
        currentLink: async (user) => {
            const row = await getMacroChannelByUserId(user.id);
            if (!row || (await isChannelGone(guild, row.channel_id))) return null;
            return { channelId: row.channel_id, webhookId: row.webhook_id, encryptedUrl: row.webhook_url };
        },
        createWebhook: async (channelId, user) => {
            const webhook = await (await textChannel(channelId)).createWebhook({ name: "Biome Hunt Tracker" });
            if (user.flower && (await isFlagEnabled(guild.id, "EXPERIMENT_WEBHOOK_FLOWERS")))
                await ensureFlower(webhook, user.flower, logger);
            return { id: webhook.id, url: webhook.url };
        },
        moveWebhook: async (webhookId, channelId) => {
            await (await client.fetchWebhook(webhookId)).edit({ channel: channelId });
        },
        deleteWebhook: async (webhookId) => {
            await (await client.fetchWebhook(webhookId)).delete();
        },
        save: linkMacroChannel,
        saveWebhook: replaceMacroWebhook,
        giveAccess: async (memberId, channelId) => {
            try {
                const channel = await textChannel(channelId);
                const member = await guild.members.fetch(memberId);
                if (channel.permissionsFor(member).has(MEMBER_ACCESS)) return true;
                await channel.permissionOverwrites.edit(member, { ViewChannel: true, ReadMessageHistory: true, SendMessages: true });
                return true;
            } catch (err) {
                logger.warn(`Could not give a member access to ${channelId}`, { error: String(err) });
                return false;
            }
        },
        track: (userId, channelId, webhookId) => {
            unregisterChannelByUserId(userId);
            registerChannel(channelId, { userId, guildId: guild.id, webhookId });
        },
        encrypt,
        dm: async (memberId, message) => {
            await (await guild.members.fetch(memberId)).send(message);
        },
        postMoved: async (oldChannelId, memberId, channelId, sameWebhook) => {
            const next = sameWebhook
                ? "You don't need to change anything in your macro."
                : "Run `/webhook` to get your new webhook and paste it in your macro.";
            const text = `<@${memberId}>, your macro channel is now <#${channelId}>. ${next}`;
            await (await textChannel(oldChannelId)).send({
                flags: MessageFlags.IsComponentsV2,
                components: [new ContainerBuilder().setAccentColor(0x5865f2).addTextDisplayComponents((td) => td.setContent(text))],
                allowedMentions: { users: [memberId] },
            });
        },
        deleteChannel: async (channelId) => {
            await (await textChannel(channelId)).delete();
        },
        log: (memberId) =>
            insertMemberLog(guild.id, memberId, adminId, { kind: "channel_set_up", detail: {} }).catch((err) =>
                logger.warn("Could not write the member log", { error: String(err) }),
            ),
    };
}
