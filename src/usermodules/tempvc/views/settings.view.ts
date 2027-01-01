import { PermissionFlagsBits } from "discord.js";
import { defineView, type GuildCommandContext, type HandlerContext, paginationHandlers, type ViewDefinition } from "@/define";
import { permissionName } from "@/utils/permission-names";
import { listBlocks } from "../repository/blocks.repository";
import { addGenerator, removeGenerator } from "../repository/generators.repository";
import { type ConfigPatch, getConfig, updateConfig } from "../repository/guilds.repository";
import { clearName, listNames } from "../repository/names.repository";
import { blockSeconds } from "../services/block-duration";
import { checkName, type NameVars } from "../services/naming";
import { tempVcRuntime } from "../services/runtime";
import { state as rooms } from "../services/state";
import { flagOn, settings } from "../settings";
import { type BlockRow, type GuildConfig, type NameRow, type OwnerPerm, TempVcError } from "../types";
import { flagsView } from "./flags.view";
import { PER_PAGE, pageCount, renderSettings, type ScreenName } from "./settings.screens";

/** The database and Discord calls the menu needs, injected so its tests never hit either. */
export interface SettingsDeps {
    /** Whose names the template preview uses. */
    viewer: Omit<NameVars, "number">;
    getConfig(): Promise<GuildConfig>;
    updateConfig(patch: ConfigPatch): Promise<GuildConfig>;
    generators(): string[];
    addGenerator(channelId: string): Promise<void>;
    removeGenerator(channelId: string): Promise<void>;
    isTempChannel(channelId: string): boolean;
    /** Permissions the bot lacks to run this generator. */
    missingPerms(generatorId: string, config: GuildConfig): string[];
    /** Owner permissions the bot can't give, by name. */
    lacks(perms: OwnerPerm[]): string[];
    /** Of these permissions, the ones the person using the menu doesn't have, by name. */
    setterLacks(perms: OwnerPerm[]): Promise<string[]>;
    listNames(): Promise<NameRow[]>;
    clearName(userId: string): Promise<void>;
    listBlocks(): Promise<BlockRow[]>;
    block(input: { userId: string; seconds: number | null; reason: string | null }): Promise<void>;
    unblock(userId: string): Promise<unknown>;
    isBot(userId: string): boolean;
}

export interface SettingsState {
    screen: ScreenName;
    /** Page of the list on the current screen (0-based). */
    page: number;
    viewer: SettingsDeps["viewer"];
    config: GuildConfig;
    generators: { id: string; missing: string[] }[];
    names: NameRow[];
    blocks: BlockRow[];
}

type Ctx = HandlerContext<SettingsState, void>;

export function buildSettingsDeps(ctx: GuildCommandContext): SettingsDeps {
    const guildId = ctx.guild.id;
    const { service, gateway } = tempVcRuntime(ctx.client);
    return {
        viewer: { userName: ctx.user.username, userDisplay: ctx.member.displayName, userId: ctx.user.id },
        getConfig: () => getConfig(guildId),
        updateConfig: (patch) => updateConfig(guildId, patch),
        generators: () => rooms.generatorsOf(guildId),
        async addGenerator(channelId) {
            await addGenerator(guildId, channelId);
            rooms.addGenerator({ guild_id: guildId, channel_id: channelId });
        },
        async removeGenerator(channelId) {
            await removeGenerator(channelId);
            rooms.removeGenerator(channelId);
        },
        isTempChannel: (channelId) => rooms.channel(channelId) !== undefined,
        missingPerms: (generatorId, config) => gateway.missingPerms(guildId, generatorId, config),
        lacks: (perms) => gateway.lacks(guildId, perms),
        async setterLacks(perms) {
            const member = await ctx.guild.members.fetch(ctx.user.id).catch(() => null);
            return perms
                .map((perm) => PermissionFlagsBits[perm])
                .filter((bit) => !member?.permissions.has(bit))
                .map(permissionName);
        },
        listNames: () => listNames(guildId),
        clearName: (userId) => clearName(guildId, userId),
        listBlocks: () => listBlocks(guildId),
        block: (input) => service.block({ ...input, guildId, by: ctx.user.id }),
        unblock: (userId) => service.unblock({ guildId, userId, by: ctx.user.id }),
        isBot: (userId) => ctx.client.users.cache.get(userId)?.bot ?? false,
    };
}

/** A whole number from `min` to `max`, or null. */
function wholeNumber(text: string, min: number, max: number): number | null {
    const value = /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
    return value >= min && value <= max ? value : null;
}

/** `/tempvc settings`: generators, channel names, limits, blocked members, alerts and flags. */
export function settingsView(deps: SettingsDeps): ViewDefinition<SettingsState, void, void> {
    const readGenerators = (config: GuildConfig) => deps.generators().map((id) => ({ id, missing: deps.missingPerms(id, config) }));

    const save = async (c: Ctx, patch: ConfigPatch) => {
        c.state.config = await deps.updateConfig(patch);
    };
    /** After a row is removed, the page it was on may be gone. */
    const keepPage = (c: Ctx) => {
        c.state.page = Math.min(c.state.page, pageCount(c.state) - 1);
    };
    const go = (screen: ScreenName) => (c: Ctx) => {
        Object.assign(c.state, { screen, page: 0 });
    };
    /** One handler per row of a page: `<key>:0` to `<key>:4`. */
    const rows = <T>(key: string, list: (s: SettingsState) => T[], run: (c: Ctx, row: T) => Promise<void>) =>
        Object.fromEntries(
            Array.from({ length: PER_PAGE }, (_, i) => [
                `${key}:${i}`,
                async (c: Ctx) => {
                    const row = list(c.state)[c.state.page * PER_PAGE + i];
                    if (row === undefined) return;
                    await run(c, row);
                    keepPage(c);
                },
            ]),
        );

    const limitForm = (column: "member_limit" | "server_limit", title: string) => async (c: Ctx) => {
        const values = await c.modal({
            title,
            fields: [
                {
                    key: "value",
                    label: `1 to ${settings.maxLimit} (empty = no limit)`,
                    required: false,
                    maxLength: 3,
                    value: c.state.config[column]?.toString(),
                },
            ],
        });
        if (!values) return;
        const typed = (values.value ?? "").trim();
        const value = typed ? wholeNumber(typed, 1, settings.maxLimit) : null;
        if (typed && value === null) return c.notify(`Enter a whole number from 1 to ${settings.maxLimit}, or nothing for no limit.`);
        await save(c, { [column]: value });
    };

    return defineView<SettingsState, void, void>({
        name: "tempvc.settings",
        initial: async () => {
            const [config, names, blocks] = await Promise.all([deps.getConfig(), deps.listNames(), deps.listBlocks()]);
            return { screen: "main", page: 0, viewer: deps.viewer, config, generators: readGenerators(config), names, blocks };
        },
        render: renderSettings,
        on: {
            ...paginationHandlers<SettingsState>({ pages: pageCount }),
            close: (c) => c.done(),
            back: (c) => {
                Object.assign(c.state, { screen: "main", page: 0 });
            },
            "open:generators": go("generators"),
            "open:names": go("names"),
            "open:alert": go("alert"),
            "open:blocks": go("blocks"),
            "open:flags": async (c) => {
                // The child saves each change itself, so read the result even if it ended some other way.
                await c.open(
                    flagsView({ save: deps.updateConfig, lacks: deps.lacks, setterLacks: deps.setterLacks }, { back: true }),
                    c.state.config,
                );
                c.state.config = await deps.getConfig();
                c.state.generators = readGenerators(c.state.config);
            },

            memberLimit: limitForm("member_limit", "Channels per member"),
            serverLimit: limitForm("server_limit", "Channels in the server"),
            emptyDelay: async (c) => {
                const values = await c.modal({
                    title: "Delete when empty",
                    fields: [
                        {
                            key: "value",
                            label: `Seconds to wait (0 to ${settings.maxEmptyDelayS})`,
                            required: true,
                            maxLength: 3,
                            value: String(c.state.config.empty_delay_s),
                        },
                    ],
                });
                if (!values) return;
                const seconds = wholeNumber(values.value ?? "", 0, settings.maxEmptyDelayS);
                if (seconds === null) return c.notify(`Enter a whole number of seconds from 0 to ${settings.maxEmptyDelayS}.`);
                await save(c, { empty_delay_s: seconds });
            },

            addGenerator: async (c) => {
                const id = c.values[0];
                if (!id) return;
                if (deps.isTempChannel(id)) return c.notify("That is a temporary channel, so it can't be a generator.");
                if (!c.state.generators.some((g) => g.id === id)) await deps.addGenerator(id);
                c.state.generators = readGenerators(c.state.config);
                c.state.page = pageCount(c.state) - 1;
            },
            ...rows(
                "removeGenerator",
                (s) => s.generators,
                async (c, { id }) => {
                    await deps.removeGenerator(id);
                    c.state.generators = readGenerators(c.state.config);
                },
            ),

            mode: async (c) => {
                await save(c, { name_mode: c.state.config.name_mode === "server" ? "members" : "server" });
                c.state.page = 0;
            },
            template: async (c) => {
                const values = await c.modal({
                    title: "Channel name",
                    fields: [
                        {
                            key: "value",
                            label: "Name",
                            required: true,
                            maxLength: settings.maxName,
                            value: c.state.config.name_template,
                            placeholder: "{user_display}'s channel",
                        },
                    ],
                });
                if (!values) return;
                try {
                    const template = checkName(values.value ?? "", flagOn(c.state.config, "BLOCK_LINKS_IN_NAMES"));
                    await save(c, { name_template: template });
                } catch (err) {
                    if (!(err instanceof TempVcError)) throw err;
                    await c.notify(err.message);
                }
            },
            ...rows(
                "clearName",
                (s) => s.names,
                async (c, row) => {
                    await deps.clearName(row.user_id);
                    c.state.names = await deps.listNames();
                },
            ),

            alert: async (c) => {
                await save(c, { alert_channel_id: c.values[0] ?? null });
                c.state.screen = "main";
            },

            addBlock: async (c) => {
                const userId = c.values[0];
                if (!userId) return;
                if (deps.isBot(userId)) return c.notify("Bots never create channels, so there is nothing to block.");
                const values = await c.modal({
                    title: "Block a member",
                    fields: [
                        { key: "duration", label: "Duration (empty = permanent)", placeholder: "2h, 7d", required: false, maxLength: 20 },
                        {
                            key: "reason",
                            label: "Reason (shown to the member)",
                            style: "paragraph",
                            required: false,
                            maxLength: settings.maxReason,
                        },
                    ],
                });
                if (!values) return;
                const typed = (values.duration ?? "").trim();
                let seconds: number | null = null;
                try {
                    seconds = typed ? blockSeconds(typed) : null;
                } catch (err) {
                    if (!(err instanceof TempVcError)) throw err;
                    return c.notify(err.message);
                }
                if (typed && seconds === null) return c.notify("I can't read that duration. Try `2h` or `7d`.");
                await deps.block({ userId, seconds, reason: (values.reason ?? "").trim() || null });
                c.state.blocks = await deps.listBlocks();
                c.state.page = 0;
            },
            ...rows(
                "unblock",
                (s) => s.blocks,
                async (c, row) => {
                    await deps.unblock(row.user_id);
                    c.state.blocks = await deps.listBlocks();
                },
            ),
        },
    });
}
