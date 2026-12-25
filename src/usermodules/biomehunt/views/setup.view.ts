import { ButtonStyle, ChannelType, type Guild, PermissionFlagsBits } from "discord.js";
import { config } from "@/config";
import type { BotClient } from "@/core/bot-client";
import { confirm, defineView, type HandlerContext, type ViewDefinition } from "@/define";
import { EmbedFormatter } from "@/utils/format";
import { formatBiomeName } from "../constants/biomes.constants";
import {
    deleteCategory,
    getEnabledCategories,
    getOrCreateGuildConfig,
    insertCategory,
    setLogChannel,
} from "../repository/guilds.repository";
import { changedTargets, emptyGroups, type FindGroupKey, planFinds } from "../services/setup-finds.service";
import type { BiomeForwardRow } from "../types";
import { defaultForwardsDeps, type ForwardsDeps, forwardsView } from "./forwards.view";
import { findGroups, renderSetup } from "./setup.screens";

const ORANGE = 0xf0b232;

export type SetupContext = HandlerContext<SetupState, void>;

/** What the View needs that would otherwise be a DB/Discord call or another menu, injected so its tests never hit any of them. */
export interface SetupDeps {
    /** Creates the server's row when it's new - the log channel is only saved on an existing one. */
    load(): Promise<{ categoryIds: string[]; logChannelId: string | null }>;
    addCategory(categoryId: string): Promise<void>;
    removeCategory(categoryId: string): Promise<void>;
    /** Makes the private "Macro channels" category; throws when the bot may not. */
    createCategory(): Promise<string>;
    /** Makes a read-only channel for each group; throws, leaving nothing behind, when the bot may not. */
    createFindChannels(keys: FindGroupKey[]): Promise<Partial<Record<FindGroupKey, string>>>;
    /** Makes the private log channel; throws when the bot may not. */
    createLogChannel(): Promise<string>;
    setLogChannel(channelId: string): Promise<void>;
    forwards: ForwardsDeps;
    openRoles(c: SetupContext): Promise<void>;
    openGuide(c: SetupContext): Promise<void>;
}

export interface SetupInput {
    /** Opened from the guide: the last screen goes back to it instead of opening another. */
    fromGuide?: boolean;
}

export interface SetupState {
    screen: "macro" | "finds" | "log" | "done" | "cancelled";
    fromGuide: boolean;
    /** The categories in the select - saved on Next. */
    categoryIds: string[];
    savedCategoryIds: string[];
    /** "Create one for me" was used, so it isn't offered twice. */
    created: boolean;
    forwards: BiomeForwardRow[];
    /** Channels picked on the Finds step and not saved yet. */
    picks: Partial<Record<FindGroupKey, string>>;
    /** Channels made by "Create them for me", so a second press reuses them. */
    createdFinds: Partial<Record<FindGroupKey, string>>;
    createdLogId: string | null;
    /** Biomes and merchants changed one by one in Customize. */
    customized: string[];
    logChannelId: string | null;
    savedLogChannelId: string | null;
    /** Channels the bot can't post in, checked for the last screen. */
    blocked: string[];
}

/**
 * A category only administrators, the bot and each channel's own member can see: macro channels copy
 * their category's permissions. The bot may only grant what it has itself.
 */
async function createMacroCategory(guild: Guild): Promise<string> {
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const wanted = [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageWebhooks,
    ];
    const category = await guild.channels.create({
        name: "Macro channels",
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: me.id, allow: wanted.filter((p) => me.permissions.has(p)) },
        ],
    });
    return category.id;
}

const FIND_CHANNEL_NAMES: Record<FindGroupKey, string> = { rare: "rare-biomes", merchant: "merchants", rest: "biomes" };

/** Whoever can see the server's channels can read these; only the bot posts. */
async function createFindChannels(guild: Guild, keys: FindGroupKey[]): Promise<Partial<Record<FindGroupKey, string>>> {
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const wanted = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    const permissionOverwrites = [
        { id: guild.id, deny: [PermissionFlagsBits.SendMessages] },
        { id: me.id, allow: wanted.filter((p) => me.permissions.has(p)) },
    ];
    const made: Array<{ delete(): Promise<unknown> }> = [];
    try {
        const parent = await guild.channels.create({ name: "Finds", type: ChannelType.GuildCategory, permissionOverwrites });
        made.push(parent);
        const ids: Partial<Record<FindGroupKey, string>> = {};
        for (const key of keys) {
            const channel = await guild.channels.create({
                name: FIND_CHANNEL_NAMES[key],
                type: ChannelType.GuildText,
                parent: parent.id,
                permissionOverwrites,
            });
            made.push(channel);
            ids[key] = channel.id;
        }
        return ids;
    } catch (err) {
        for (const channel of made) await channel.delete().catch(() => {});
        throw err;
    }
}

/** Only administrators and the bot can see it. */
async function createLogChannel(guild: Guild): Promise<string> {
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const wanted = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    const channel = await guild.channels.create({
        name: "bot-logs",
        type: ChannelType.GuildText,
        permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: me.id, allow: wanted.filter((p) => me.permissions.has(p)) },
        ],
    });
    return channel.id;
}

export function defaultSetupDeps(client: BotClient, guild: Guild, open: Pick<SetupDeps, "openRoles" | "openGuide">): SetupDeps {
    return {
        load: async () => {
            const row = await getOrCreateGuildConfig(guild.id);
            const categories = await getEnabledCategories(guild.id);
            return { categoryIds: categories.map((c) => c.discord_category_id), logChannelId: row.log_channel_id };
        },
        addCategory: (id) => insertCategory(guild.id, id),
        removeCategory: async (id) => {
            await deleteCategory(guild.id, id);
        },
        createCategory: () => createMacroCategory(guild),
        createFindChannels: (keys) => createFindChannels(guild, keys),
        createLogChannel: () => createLogChannel(guild),
        setLogChannel: (id) => setLogChannel(guild.id, id),
        forwards: defaultForwardsDeps(client, guild),
        ...open,
    };
}

/**
 * `/admin setup`: the three things a new server needs (macro channels, where finds go, the log channel),
 * then what is set. A step saves on its own Next; Skip and Back save nothing. One View instead of a `flow`
 * because the last screen has working buttons.
 */
export function setupView(deps: SetupDeps): ViewDefinition<SetupState, void, SetupInput> {
    /** Saves the category select, if it changed. */
    async function saveCategories(s: SetupState): Promise<void> {
        for (const id of s.categoryIds.filter((v) => !s.savedCategoryIds.includes(v))) await deps.addCategory(id);
        for (const id of s.savedCategoryIds.filter((v) => !s.categoryIds.includes(v))) await deps.removeCategory(id);
        s.savedCategoryIds = [...s.categoryIds];
    }

    /** Saves the picked find channels, asking first when that moves posts the select didn't show. False = the admin said no. */
    async function saveFinds(c: SetupContext): Promise<boolean> {
        const s = c.state;
        s.forwards = await deps.forwards.getForwards();
        const { writes, overwrites } = planFinds(findGroups(), s.picks, s.forwards, s.customized);
        const write = async () => {
            for (const w of writes) await deps.forwards.setForward(w.biome, w.channelId, w.roleId);
        };
        if (overwrites.length > 0) {
            const confirmed = await c.open(
                confirm({
                    name: "biomehunt.setup-overwrite",
                    title: "Move these posts?",
                    body: overwrites.map((o) => `${formatBiomeName(o.biome)} is posted in <#${o.channelId}> now.`).join("\n"),
                    color: ORANGE,
                    confirmLabel: "Move them",
                    confirmStyle: ButtonStyle.Primary,
                    cancelStyle: ButtonStyle.Secondary,
                    onConfirm: async () => {
                        await write();
                        return EmbedFormatter.success("Moved.");
                    },
                }),
                undefined,
            );
            if (!confirmed) return false;
        } else {
            await write();
        }
        s.picks = {};
        s.forwards = await deps.forwards.getForwards();
        return true;
    }

    /** "Create one for me", on each step. */
    async function create(s: SetupState): Promise<void> {
        if (s.screen === "macro") {
            s.categoryIds = [...s.categoryIds, await deps.createCategory()];
            s.created = true;
        } else if (s.screen === "finds") {
            const empty = emptyGroups(findGroups(), s.picks, s.forwards, s.customized);
            const missing = empty.filter((key) => !s.createdFinds[key]);
            if (missing.length > 0) s.createdFinds = { ...s.createdFinds, ...(await deps.createFindChannels(missing)) };
            s.picks = { ...s.picks, ...Object.fromEntries(empty.map((key) => [key, s.createdFinds[key]])) };
        } else {
            s.createdLogId ??= await deps.createLogChannel();
            s.logChannelId = s.createdLogId;
        }
    }

    async function finish(s: SetupState): Promise<void> {
        s.forwards = await deps.forwards.getForwards();
        const ids = [...new Set([...s.forwards.map((f) => f.channel_id), ...(s.savedLogChannelId ? [s.savedLogChannelId] : [])])];
        const ok = await Promise.all(ids.map((id) => deps.forwards.canPost(id)));
        s.blocked = ids.filter((_, i) => !ok[i]);
        s.screen = "done";
    }

    const next = async (c: SetupContext) => {
        const s = c.state;
        if (s.screen === "macro") {
            await saveCategories(s);
            s.screen = "finds";
        } else if (s.screen === "finds") {
            if (await saveFinds(c)) s.screen = "log";
        } else if (s.logChannelId) {
            await deps.setLogChannel(s.logChannelId);
            s.savedLogChannelId = s.logChannelId;
            await finish(s);
        }
    };

    return defineView<SetupState, void, SetupInput>({
        name: "biomehunt.setup",
        timeoutMs: config.ui.flowStepTimeoutMs,
        initial: async (input) => {
            const { categoryIds, logChannelId } = await deps.load();
            return {
                screen: "macro",
                fromGuide: input.fromGuide ?? false,
                categoryIds,
                savedCategoryIds: categoryIds,
                created: false,
                forwards: await deps.forwards.getForwards(),
                picks: {},
                createdFinds: {},
                createdLogId: null,
                customized: [],
                logChannelId,
                savedLogChannelId: logChannelId,
                blocked: [],
            };
        },
        render: renderSetup,
        on: {
            next,
            skip: async (c) => {
                if (c.state.screen === "finds") Object.assign(c.state, { picks: {}, screen: "log" });
                else {
                    c.state.logChannelId = c.state.savedLogChannelId;
                    await finish(c.state);
                }
            },
            back: (c) => {
                c.state.screen = c.state.screen === "log" ? "finds" : "macro";
            },
            cancel: (c) => {
                c.state.screen = "cancelled";
                c.done();
            },

            categories: (c) => {
                c.state.categoryIds = [...c.values];
            },
            create: async (c) => {
                try {
                    await create(c.state);
                } catch {
                    const pick = c.state.screen === "macro" ? "category" : "channel";
                    await c.notify(`I couldn't create it. Give me the Manage Channels permission, or pick a ${pick}.`);
                }
            },

            ...Object.fromEntries(
                (["rare", "merchant", "rest"] as const).map((key) => [
                    `group:${key}`,
                    (c: SetupContext) => {
                        const picks = { ...c.state.picks };
                        if (c.values[0]) picks[key] = c.values[0];
                        else delete picks[key];
                        c.state.picks = picks;
                    },
                ]),
            ),
            customize: async (c) => {
                if (!(await saveFinds(c))) return;
                const before = c.state.forwards;
                await c.open(forwardsView(deps.forwards), { setup: true });
                c.state.forwards = await deps.forwards.getForwards();
                c.state.customized = [...new Set([...c.state.customized, ...changedTargets(before, c.state.forwards)])];
            },

            log: (c) => {
                c.state.logChannelId = c.values[0] ?? null;
            },

            roles: (c) => deps.openRoles(c),
            test: async (c) => {
                const targets = findGroups().flatMap((g) => g.targets);
                const forward = targets.flatMap((t) => c.state.forwards.find((f) => f.biome === t) ?? [])[0];
                if (!forward) return;
                try {
                    await deps.forwards.sendTest(forward.biome, "instant", c.user.id);
                } catch {
                    await c.notify(`I couldn't post in <#${forward.channel_id}>.`);
                    return;
                }
                await c.notify(`Test post sent to <#${forward.channel_id}>.`);
            },
            guide: async (c) => {
                if (c.state.fromGuide) c.done();
                else await deps.openGuide(c);
            },
            close: (c) => c.done(),
        },
    });
}
