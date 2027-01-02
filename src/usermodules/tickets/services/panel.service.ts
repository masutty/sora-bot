import { type Client, DiscordAPIError, type MessageCreateOptions, MessageFlags } from "discord.js";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import * as panelRepo from "../repository/panels.repository";
import * as typeRepo from "../repository/types.repository";
import { settings } from "../settings";
import type { Layout, PanelRow, TypeRow } from "../types";
import {
    buildPanelPayload,
    type CapacityResult,
    capacity,
    type PanelPayload,
    panelJson,
    type VisibleEntry,
    visibleEntries,
} from "../views/panel.render";
import { formatMissing, panelChannelMissing } from "./bot-perms";

const logger = new Logger("tickets.panel");

/** Discord error codes for "the message/channel is gone" and "the bot can no longer reach it". */
const UNREACHABLE = new Set([10003, 10008, 50001, 50013]);
/** The message or its channel was deleted. Not being allowed to read it doesn't count. */
const DELETED = new Set([10003, 10008]);
const INVALID_BODY = 50035;

const CANT_POST = "I can't post in that channel.";
const REJECTED = "Discord rejected the panel. Check its emojis and images.";
const MISSING = "This panel no longer exists.";

/** Why a panel action did not happen. `reason` is safe to show the user as is. */
export interface Refusal {
    ok: false;
    reason: string;
    suggest?: Layout | "split";
}

export type PanelResult = { ok: true; panel: PanelRow } | Refusal;
/** `gone`: the posted message was deleted by hand, so the UI can offer Repost. */
export type UpdateResult = { ok: true; panel: PanelRow } | (Refusal & { gone?: true });
export type LayoutResult = { ok: true; panel: PanelRow; capacity: CapacityResult } | Refusal;
export type OnePerTypeResult = { ok: true; panels: PanelRow[]; failed: { typeName: string; reason: string }[] } | Refusal;

/** Thrown by the Discord side of the deps with a reason that is safe to show the user. */
export class PublishError extends Error {}

export interface PanelDeps {
    store: Pick<
        typeof panelRepo,
        | "getPanel"
        | "listPanels"
        | "countPanels"
        | "insertPanel"
        | "updatePanel"
        | "deletePanel"
        | "duplicatePanel"
        | "listEntries"
        | "addEntry"
        | "listPanelsForType"
    >;
    listTypes(guildId: string): Promise<TypeRow[]>;
    send(channelId: string, payload: MessageCreateOptions): Promise<string>;
    /** "gone" when the message or channel no longer exists or the bot lost access. */
    edit(channelId: string, messageId: string, payload: MessageCreateOptions): Promise<"ok" | "gone">;
    /** False only when Discord says the message or its channel is gone. */
    exists(channelId: string, messageId: string): Promise<boolean>;
    remove(channelId: string, messageId: string): Promise<void>;
    /** The bot's permissions in the channel and its name; null when the channel can't be found. */
    channelPerms(channelId: string): Promise<{ have: bigint; name: string } | null>;
}

export function defaultPanelDeps(client: Client): PanelDeps {
    const channelOf = async (channelId: string) => {
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isSendable()) throw new PublishError(CANT_POST);
        return channel;
    };
    const unreachable = (err: unknown) => err instanceof DiscordAPIError && UNREACHABLE.has(Number(err.code));
    const invalidBody = (err: unknown) => err instanceof DiscordAPIError && Number(err.code) === INVALID_BODY;
    return {
        store: panelRepo,
        listTypes: typeRepo.listTypes,
        async send(channelId, payload) {
            const channel = await channelOf(channelId);
            try {
                return (await channel.send(payload)).id;
            } catch (err) {
                if (unreachable(err)) throw new PublishError(CANT_POST);
                if (invalidBody(err)) throw new PublishError(REJECTED);
                throw err;
            }
        },
        async edit(channelId, messageId, payload) {
            try {
                const channel = await channelOf(channelId);
                await channel.messages.edit(messageId, payload as never);
                return "ok";
            } catch (err) {
                if (err instanceof PublishError || unreachable(err)) return "gone";
                if (invalidBody(err)) throw new PublishError(REJECTED);
                throw err;
            }
        },
        async exists(channelId, messageId) {
            try {
                const channel = await client.channels.fetch(channelId);
                if (channel?.isTextBased()) await channel.messages.fetch({ message: messageId, force: true });
                return true;
            } catch (err) {
                return !(err instanceof DiscordAPIError && DELETED.has(Number(err.code)));
            }
        },
        async remove(channelId, messageId) {
            try {
                const channel = await channelOf(channelId);
                await channel.messages.delete(messageId);
            } catch (err) {
                if (err instanceof PublishError || unreachable(err)) return;
                throw err;
            }
        },
        async channelPerms(channelId) {
            const channel = await client.channels.fetch(channelId).catch(() => null);
            if (!channel || !("guild" in channel) || !("permissionsFor" in channel)) return null;
            const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe());
            return { have: channel.permissionsFor(me)?.bitfield ?? 0n, name: channel.name };
        },
    };
}

/** The posted message body: the pure payload plus the Components V2 flag. */
export function panelMessage(panel: PanelRow, visible: VisibleEntry[]): MessageCreateOptions {
    return { ...buildPanelPayload(panel, visible), flags: MessageFlags.IsComponentsV2 } as MessageCreateOptions;
}

/** A PublishError becomes a refusal; anything else is a real bug and keeps propagating. */
const refusal = (err: unknown): Refusal => {
    if (err instanceof PublishError) return { ok: false, reason: err.message };
    throw err;
};

const tooBig = (fit: Extract<CapacityResult, { ok: false }>): Refusal => ({
    ok: false,
    reason: fit.reason,
    ...(fit.suggest && { suggest: fit.suggest }),
});

export function panelService(deps: PanelDeps) {
    const { store } = deps;

    async function view(panel: PanelRow) {
        const [entries, types] = await Promise.all([store.listEntries(panel.id), deps.listTypes(panel.guild_id)]);
        const visible = visibleEntries(entries, types);
        return { visible, fit: capacity(panel, visible) };
    }

    /** Readable refusal when the bot can't post in the channel, else null. */
    async function channelRefusal(channelId: string): Promise<Refusal | null> {
        const perms = await deps.channelPerms(channelId);
        if (!perms) return { ok: false, reason: CANT_POST };
        const missing = formatMissing(panelChannelMissing(perms.have), `#${perms.name}`, "post panels");
        return missing ? { ok: false, reason: missing } : null;
    }

    const dropMessage = (panel: PanelRow) =>
        panel.channel_id && panel.message_id
            ? deps.remove(panel.channel_id, panel.message_id).catch((err) => logger.warn(`Could not remove a panel message: ${err}`))
            : Promise.resolve();

    /** Posts a fresh message in the channel, stores its ids, then removes the old message. */
    async function post(panel: PanelRow, channelId: string): Promise<PanelResult> {
        const { visible, fit } = await view(panel);
        if (visible.length === 0) return { ok: false, reason: "Add at least one enabled ticket type before posting the panel." };
        if (!fit.ok) return tooBig(fit);
        const blocked = await channelRefusal(channelId);
        if (blocked) return blocked;
        try {
            const messageId = await deps.send(channelId, panelMessage(panel, visible));
            const ids = { channel_id: channelId, message_id: messageId, posted_message: panelJson(panel, visible) };
            const updated = (await store.updatePanel(panel.id, ids)) ?? panel;
            await dropMessage(panel);
            return { ok: true, panel: updated };
        } catch (err) {
            return refusal(err);
        }
    }

    const slotsLeft = async (guildId: string) => settings.maxPanels - (await store.countPanels(guildId));
    const full = (): Refusal => ({ ok: false, reason: `A server can have at most ${settings.maxPanels} panels.` });

    async function refreshOne(panel: PanelRow): Promise<void> {
        if (!panel.channel_id || !panel.message_id) return;
        try {
            const { visible, fit } = await view(panel);
            // With nothing to show the panel is the empty line, whatever its layout needs.
            if (visible.length > 0 && !fit.ok) {
                return void logger.warn(`Panel ${panel.id} does not fit and was not refreshed: ${fit.reason}`);
            }
            if ((await deps.edit(panel.channel_id, panel.message_id, panelMessage(panel, visible))) === "gone") {
                return void logger.warn(`The message of panel ${panel.id} is gone.`);
            }
            await store.updatePanel(panel.id, { posted_message: panelJson(panel, visible) });
        } catch (err) {
            logger.warn(`Could not refresh panel ${panel.id}: ${err}`);
        }
    }

    const service = {
        async createPanel(guildId: string, name: string, data: panelRepo.PanelPatch = {}): Promise<PanelResult> {
            if ((await slotsLeft(guildId)) < 1) return full();
            return { ok: true, panel: await store.insertPanel(guildId, name, data) };
        },

        async duplicatePanel(panelId: number): Promise<PanelResult> {
            const source = await store.getPanel(panelId);
            if (!source) return { ok: false, reason: MISSING };
            if ((await slotsLeft(source.guild_id)) < 1) return full();
            const copy = await store.duplicatePanel(panelId, `${source.name} (copy)`.slice(0, 100));
            return copy ? { ok: true, panel: copy } : { ok: false, reason: MISSING };
        },

        /** Deletes the panel and, when it can, its posted message. False when the panel did not exist. */
        async deletePanel(panelId: number): Promise<boolean> {
            const panel = await store.getPanel(panelId);
            if (!panel) return false;
            await dropMessage(panel);
            return store.deletePanel(panelId);
        },

        /** Edits the posted message in place. `gone` when the message no longer exists. */
        async updatePanel(panelId: number): Promise<UpdateResult> {
            const panel = await store.getPanel(panelId);
            if (!panel) return { ok: false, reason: MISSING };
            if (!panel.channel_id || !panel.message_id) return { ok: false, reason: "This panel isn't posted yet." };
            const { visible, fit } = await view(panel);
            if (!fit.ok) return tooBig(fit);
            try {
                const result = await deps.edit(panel.channel_id, panel.message_id, panelMessage(panel, visible));
                if (result === "gone") {
                    return { ok: false, gone: true, reason: "The panel message was deleted. Repost it to bring it back." };
                }
                const saved = await store.updatePanel(panel.id, { posted_message: panelJson(panel, visible) });
                return { ok: true, panel: saved ?? panel };
            } catch (err) {
                return refusal(err);
            }
        },

        /** True when the panel was posted and its message has been deleted since. */
        async messageGone(panelId: number): Promise<boolean> {
            const panel = await store.getPanel(panelId);
            if (!panel?.channel_id || !panel.message_id) return false;
            return !(await deps.exists(panel.channel_id, panel.message_id));
        },

        /** Why the bot can't post in the channel, or null. */
        async channelProblem(channelId: string): Promise<string | null> {
            return (await channelRefusal(channelId))?.reason ?? null;
        },

        /** Posts the panel in the channel; edits in place when it is already posted there. */
        async publishPanel(panelId: number, channelId: string): Promise<UpdateResult> {
            const panel = await store.getPanel(panelId);
            if (!panel) return { ok: false, reason: MISSING };
            if (panel.channel_id === channelId && panel.message_id) {
                const edited = await service.updatePanel(panelId);
                if (edited.ok || !("gone" in edited)) return edited;
            }
            return post(panel, channelId);
        },

        /** Posts the panel in the new channel, then deletes the old message. */
        async movePanel(panelId: number, channelId: string): Promise<UpdateResult> {
            return service.publishPanel(panelId, channelId);
        },

        /** Changes the layout and keeps every other field. The result says whether it fits; the posted message is not touched. */
        async setLayout(panelId: number, layout: Layout): Promise<LayoutResult> {
            const panel = await store.updatePanel(panelId, { layout });
            if (!panel) return { ok: false, reason: MISSING };
            return { ok: true, panel, capacity: (await view(panel)).fit };
        },

        /** Edits every posted panel of the guild that shows the type. Never throws. */
        async refreshPanelsForType(guildId: string, typeId: number): Promise<void> {
            try {
                for (const panel of await store.listPanelsForType(typeId)) if (panel.guild_id === guildId) await refreshOne(panel);
            } catch (err) {
                logger.warn(`Could not refresh the panels of type ${typeId}: ${err}`);
            }
        },

        /** Edits every posted panel of the guild. Never throws. */
        async refreshGuildPanels(guildId: string): Promise<void> {
            try {
                for (const panel of await store.listPanels(guildId)) await refreshOne(panel);
            } catch (err) {
                logger.warn(`Could not refresh the panels of guild ${guildId}: ${err}`);
            }
        },

        /** Creates and posts one `single` panel per enabled type, named after the type. */
        async onePanelPerType(guildId: string, channelId: string): Promise<OnePerTypeResult> {
            const types = (await deps.listTypes(guildId)).filter((t) => t.enabled);
            if (types.length === 0) return { ok: false, reason: "Enable at least one ticket type first." };
            const slots = await slotsLeft(guildId);
            if (slots < types.length) {
                return {
                    ok: false,
                    reason: `That needs ${types.length} panels but this server has room for ${Math.max(slots, 0)} more (max ${settings.maxPanels}).`,
                };
            }
            const blocked = await channelRefusal(channelId);
            if (blocked) return blocked;

            const panels: PanelRow[] = [];
            const failed: { typeName: string; reason: string }[] = [];
            for (const type of types) {
                const created = await store.insertPanel(guildId, type.name.slice(0, 100), { layout: "single" });
                await store.addEntry(created.id, type.id);
                const posted = await post(created, channelId);
                if (posted.ok) panels.push(posted.panel);
                else {
                    failed.push({ typeName: type.name, reason: posted.reason });
                    await store.deletePanel(created.id);
                }
            }
            return { ok: true, panels, failed };
        },
    };
    return service;
}

export type PanelService = ReturnType<typeof panelService>;

export type { PanelPayload };

/**
 * What the panel's message shows, or null when the panel is gone or belongs to another guild. It is what was posted,
 * not what is saved: a member picking a type must not put changes live that an admin hasn't posted.
 */
export async function currentPanelMessage(panelId: number, guildId: string): Promise<PanelPayload | null> {
    const panel = await panelRepo.getPanel(panelId);
    if (!panel || panel.guild_id !== guildId) return null;
    if (panel.posted_message) return { components: JSON.parse(panel.posted_message), allowedMentions: NO_PINGS };
    const [entries, types] = await Promise.all([panelRepo.listEntries(panel.id), typeRepo.listTypes(guildId)]);
    return buildPanelPayload(panel, visibleEntries(entries, types));
}

/** Panel and entry writes for the screens, so views and flows never write through a repository. */
export const panelWrites = {
    updatePanel: panelRepo.updatePanel,
    addEntry: panelRepo.addEntry,
    updateEntry: panelRepo.updateEntry,
    removeEntry: panelRepo.removeEntry,
    moveEntry: panelRepo.moveEntry,
};
