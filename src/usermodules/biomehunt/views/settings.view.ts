import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { slashSync } from "@/core/command/slash-sync";
import { defineView, type HandlerContext, handOutProblem, type ViewDefinition } from "@/define";
import { parseDuration } from "@/utils/duration";

import { FLAG_DEFINITIONS, MENU_FLAGS } from "../constants/flags.constants";
import { getGuildFlags, setGuildFlag } from "../repository/flags.repository";
import {
    clearCounterChannel,
    clearLogChannel,
    deleteCategory,
    fillGuildRoleForStatus,
    getEnabledCategories,
    getGuildRoles,
    getOrCreateGuildConfig,
    insertCategory,
    resetGuildConfig,
    setAutoDeleteHours,
    setGuildRoleForStatus,
    setLogChannel,
    updateAutoCreateCategories,
    updateCounterChannel,
    updateThresholds,
} from "../repository/guilds.repository";
import { getNetworkGuild } from "../repository/network.repository";
import { getQuotaRolesForGuild } from "../repository/quota-roles.repository";
import { getGuildUserCounts } from "../repository/users.repository";
import { getWeeklyMinimum } from "../repository/weekly-minimum.repository";
import { forceCounterUpdate } from "../services/guild-config.service";
import { sendLogTest } from "../services/guild-log.service";
import { recordRolePick } from "../services/role-approval.service";
import type { FindGroupKey } from "../services/setup-finds.service";
import { fillStaffLevel, forgetStaffRoles, getStaffRoles, isAdministrator, setStaffRoles } from "../services/staff.service";
import { syncStaffAccess } from "../services/staff-access.service";
import { settings } from "../settings";
import { type ActivityStatus, type FlagName, type GuildRolesConfig, NetworkStatus, type StaffLevel, type StaffRoles } from "../types";
import { defaultForwardsDeps } from "./forwards.view";
import { canBotAssignRole, roleDangerIn } from "./role-check";
import { emptyStaffLevels, emptyStatuses, formatHours, renderSettings, STATUSES } from "./settings.screens";
import { findGroups } from "./setup.screens";

/** Defaults an empty form field falls back to - same values `resetGuildConfig` writes. */
const DEFAULT_GAP_S = 20 * 60;
const DEFAULT_IDLE_S = 30 * 60;
const DEFAULT_INACTIVE_S = 24 * 3600;

/** What the View needs that would otherwise be a DB/Discord call, injected so its tests never hit any of them. */
export interface SettingsDeps extends SettingsLinks {
    updateThresholds(guildId: string, gapS: number, idleS: number, inactiveS: number): Promise<void>;
    setGuildRoleForStatus(guildId: string, status: ActivityStatus, roleId: string | null): Promise<void>;
    insertCategory(guildId: string, categoryId: string): Promise<void>;
    deleteCategory(guildId: string, categoryId: string): Promise<boolean>;
    updateAutoCreateCategories(guildId: string, enabled: boolean): Promise<void>;
    setAutoDeleteHours(guildId: string, seconds: number): Promise<void>;
    /** Only used for `AUTO_DELETE_ENABLED` and `CLEAR_PROFILE_ON_AUTODELETE`. */
    setGuildFlag(guildId: string, flag: FlagName, enabled: boolean): Promise<void>;
    updateCounterChannel(guildId: string, channelId: string): Promise<void>;
    clearCounterChannel(guildId: string): Promise<void>;
    /** Posts/edits the counter message now; resolves with the confirmation text. */
    forceCounterUpdate(guildId: string): Promise<string>;
    setLogChannel(guildId: string, channelId: string): Promise<void>;
    clearLogChannel(guildId: string): Promise<void>;
    /** Posts the test message in the log channel now; resolves with the confirmation text. */
    sendLogTest(guildId: string): Promise<string>;
    resetGuildConfig(guildId: string): Promise<void>;
    /** False when the role is managed or not below the bot's highest role. */
    canAssignRole(roleId: string): boolean;
    /** The warning for a role carrying staff permissions, or null; never blocks. */
    roleDanger?(roleId: string): string | null;
    /** Why this person can't have the bot hand out this role, or null. */
    handOutProblem?(userId: string, roleId: string): Promise<string | null>;
    /** Keeps whether a staff role was picked by an Administrator (see `recordRolePick`). */
    recordRolePick?(userId: string, roleId: string): Promise<void>;
    /**
     * Saves a level's staff roles, refreshes the server's `/` list when that changes who sees it, and lets them see
     * the private channels the bot made. Resolves with the channels where that failed.
     */
    saveStaffRoles(level: StaffLevel, roleIds: string[]): Promise<string[]>;
    /** Like `saveStaffRoles` for a level with no role. Null when another admin picked one meanwhile. */
    fillStaffRole(level: StaffLevel, roleId: string): Promise<string[] | null>;
    /** Sets a status's role when it has none. False when another admin picked one meanwhile. */
    fillStatusRole(status: ActivityStatus, roleId: string): Promise<boolean>;
    deleteRole(roleId: string): Promise<void>;
    /** Makes one of the bot's own roles and resolves with its id; throws when the bot may not. */
    createRole(kind: MacroRole): Promise<string>;
    /** Discord's own Administrator, read now. */
    isAdministrator(userId: string): Promise<boolean>;
    reload(): Promise<Omit<SettingsInput, "canEditStaff">>;
    /** Member count per status, for the live counter preview. */
    counts(guildId: string): Promise<StatusCounts>;
}

/** The menus Settings opens besides its own screens. */
export const SETTINGS_MENUS = ["forwarding", "quotas", "shop", "flags", "linkCategory", "network"] as const;
export type SettingsMenu = (typeof SETTINGS_MENUS)[number];

/** Opens another menu on the same message; resolves when the admin comes back. */
export interface SettingsLinks {
    openMenu(menu: SettingsMenu, c: SettingsContext): Promise<void>;
    openGuide(c: SettingsContext): Promise<void>;
}

/** What the other menus have set, for their lines on the overview. */
export interface SettingsSummary {
    /** Where each group of finds is posted, and which of those channels the bot can't post in. */
    finds: Array<{ key: FindGroupKey; channelIds: string[]; blocked: string[] }>;
    quotas: number;
    weeklyMinimumS: number | null;
    shop: { open: boolean; items: number };
    flagsOn: number;
    network: NetworkStatus;
}

export type MacroRole = StaffLevel | ActivityStatus;

/** Named `<bot>: Macro <title>`. The activity colors match the circles on the Roles screen. */
const MACRO_ROLES: Record<MacroRole, { title: string; color?: number }> = {
    admin: { title: "Admin" },
    mod: { title: "Moderator" },
    active: { title: "Active", color: 0x3ba55d },
    idle: { title: "Idle", color: 0xf0b232 },
    inactive: { title: "Inactive", color: 0xda373c },
};

/** What a role the bot makes looks like: no Discord permissions, not listed apart, not mentionable. */
export function macroRoleOptions(botName: string, kind: MacroRole) {
    const { title, color } = MACRO_ROLES[kind];
    return {
        name: `${botName}: Macro ${title}`,
        ...(color === undefined ? {} : { colors: { primaryColor: color } }),
        // Without this Discord copies everyone's permissions.
        permissions: [],
        hoist: false,
        mentionable: false,
    };
}

export type SettingsContext = HandlerContext<SettingsState, void>;

export type StatusCounts = Record<ActivityStatus, number>;

export interface SettingsInput {
    guildId: string;
    gapS: number;
    idleS: number;
    inactiveS: number;
    deleteAfterS: number;
    autoCreateCategories: boolean;
    counterChannelId: string | null;
    logChannelId: string | null;
    roles: GuildRolesConfig;
    categoryIds: string[];
    summary: SettingsSummary;
    autoDelete: boolean;
    clearProfileOnAutoDelete: boolean;
    /** Opens on the Roles screen, and its Back ends the view - for opening it as a child. */
    rolesOnly?: boolean;
    /** Opened from the guide: closing it goes back there. */
    fromGuide?: boolean;
    staffRoles: StaffRoles;
    /** Has Discord's Administrator: only they see and change the staff roles. */
    canEditStaff: boolean;
}

export type Screen = "home" | "advanced" | "roles" | "channels" | "autodelete" | "autodeleteWhat" | "counter" | "logs";

export interface SettingsState extends SettingsInput {
    screen: Screen;
    /** Member counts for the live counter preview, loaded when that screen opens. */
    counts: StatusCounts | null;
    /** Past the not-ready screen with "Show all settings". */
    showAll: boolean;
    rolesTab: "staff" | "activity";
}

/** The current settings of a guild, as the View's input. */
export async function loadSettingsInput(guild: Guild, userId: string): Promise<SettingsInput> {
    const guildId = guild.id;
    const [settings, canEditStaff] = await Promise.all([loadGuildSettings(guild), isAdministrator(guild, userId)]);
    return { ...settings, guildId, canEditStaff };
}

async function loadSummary(guild: Guild, flags: Record<FlagName, boolean>): Promise<SettingsSummary> {
    // Lazy, like the shop menu: the shop repository loads only when it is needed.
    const { getShop, listLiveItems } = await import("../repository/shop.repository");
    const forwards = defaultForwardsDeps(guild.client as BotClient, guild);
    const [rows, quotas, minimum, shop, items] = await Promise.all([
        forwards.getForwards(),
        getQuotaRolesForGuild(guild.id),
        getWeeklyMinimum(guild.id),
        getShop(guild.id),
        listLiveItems(guild.id),
    ]);
    const groups = findGroups().map(({ key, targets }) => ({
        key,
        channelIds: [...new Set(rows.filter((f) => targets.includes(f.biome)).map((f) => f.channel_id))],
    }));
    const used = [...new Set(groups.flatMap((g) => g.channelIds))];
    const ok = await Promise.all(used.map((id) => forwards.canPost(id)));
    const blocked = used.filter((_, i) => !ok[i]);
    return {
        finds: groups.map((g) => ({ ...g, blocked: g.channelIds.filter((id) => blocked.includes(id)) })),
        quotas: quotas.length,
        weeklyMinimumS: minimum?.target_seconds ?? null,
        shop: { open: shop?.open ?? false, items: items.length },
        flagsOn: MENU_FLAGS.filter((flag) => flags[flag]).length,
        network: (await getNetworkGuild(guild.id))?.status ?? NetworkStatus.NONE,
    };
}

async function loadGuildSettings(guild: Guild): Promise<Omit<SettingsInput, "canEditStaff">> {
    const guildId = guild.id;
    const [config, roles, categories, flags] = await Promise.all([
        getOrCreateGuildConfig(guildId),
        getGuildRoles(guildId),
        getEnabledCategories(guildId),
        getGuildFlags(guildId),
    ]);
    const staff = getStaffRoles(guildId);
    const role = (id: string | null) => (id && guild.roles.cache.has(id) ? id : null);
    const existing = (ids: string[]) => ids.filter((id) => guild.roles.cache.has(id));
    return {
        guildId,
        gapS: config.session_gap_threshold_s,
        idleS: config.idle_threshold_s,
        inactiveS: config.inactive_threshold_s,
        deleteAfterS: config.delete_inactive_after_s,
        autoCreateCategories: config.auto_create_categories,
        counterChannelId: config.counter_channel_id,
        logChannelId: config.log_channel_id,
        roles: { active: role(roles.active), idle: role(roles.idle), inactive: role(roles.inactive) },
        categoryIds: categories.map((c) => c.discord_category_id),
        summary: await loadSummary(guild, flags),
        autoDelete: flags.AUTO_DELETE_ENABLED,
        clearProfileOnAutoDelete: flags.CLEAR_PROFILE_ON_AUTODELETE,
        // A role deleted in Discord drops out here, and for good on the next save.
        staffRoles: { admin: existing(staff.admin), mod: existing(staff.mod) },
    };
}

export function defaultSettingsDeps(client: BotClient, guild: Guild, links: SettingsLinks): SettingsDeps {
    return {
        ...links,
        updateThresholds,
        setGuildRoleForStatus,
        insertCategory,
        deleteCategory,
        updateAutoCreateCategories,
        setAutoDeleteHours,
        setGuildFlag,
        updateCounterChannel,
        clearCounterChannel,
        setLogChannel,
        clearLogChannel,
        sendLogTest: (guildId) => sendLogTest(client, guildId),
        forceCounterUpdate: (guildId) => forceCounterUpdate(client, guildId),
        resetGuildConfig,
        canAssignRole: (roleId) => canBotAssignRole(guild, roleId),
        roleDanger: (roleId) => roleDangerIn(guild, roleId),
        handOutProblem: (userId, roleId) => handOutProblem(guild, userId, roleId),
        recordRolePick: (userId, roleId) => recordRolePick(guild, userId, roleId, "status"),
        saveStaffRoles: async (level, roleIds) => {
            const before = getStaffRoles(guild.id)[level];
            if (await setStaffRoles(guild.id, level, roleIds)) slashSync(client).requestSync(guild.id);
            const { failed } = await syncStaffAccess(
                guild,
                before.filter((id) => !roleIds.includes(id)),
            );
            return failed;
        },
        fillStaffRole: async (level, roleId) => {
            // One deleted in Discord shows as empty here, so it must not hold the level.
            if (await forgetStaffRoles(guild.id, (id) => !guild.roles.cache.has(id))) slashSync(client).requestSync(guild.id);
            const { filled, changed } = await fillStaffLevel(guild.id, level, roleId);
            if (!filled) return null;
            if (changed) slashSync(client).requestSync(guild.id);
            return (await syncStaffAccess(guild)).failed;
        },
        fillStatusRole: async (status, roleId) => {
            const current = (await getGuildRoles(guild.id))[status];
            if (current && guild.roles.cache.has(current)) return false;
            return fillGuildRoleForStatus(guild.id, status, current, roleId);
        },
        deleteRole: async (roleId) => void (await guild.roles.delete(roleId)),
        createRole: async (kind) => (await guild.roles.create(macroRoleOptions(client.user?.displayName ?? "Bot", kind))).id,
        isAdministrator: (userId) => isAdministrator(guild, userId),
        reload: () => loadGuildSettings(guild),
        counts: getGuildUserCounts,
    };
}

type Ctx = SettingsContext;

const accessProblem = (channelIds: string[]) =>
    channelIds.length === 0
        ? null
        : `I couldn't change who sees ${channelIds.map((id) => `<#${id}>`).join(" ")}. Give me the Manage Roles permission, or change it there yourself.`;

/** Seconds of a form field, the default when it's empty, or `undefined` when it's invalid. */
function fieldSeconds(raw: string | undefined, unit: "m" | "h", fallback: number): number | undefined {
    const text = (raw ?? "").trim();
    if (text === "") return fallback;
    return parseDuration(text, unit) ?? undefined;
}

const goTo = (screen: Screen) => (c: Ctx) => {
    c.state.screen = screen;
};

/**
 * `/admin settings`: one overview of how the server is set up, with a screen per setting and the rarely changed ones under Advanced. Opens
 * on just the missing macro channel category when the server isn't ready. Every change saves at once.
 */
export function settingsView(deps: SettingsDeps): ViewDefinition<SettingsState, void, SettingsInput> {
    return defineView<SettingsState, void, SettingsInput>({
        name: "biomehunt.settings",
        initial: (input) => ({
            ...input,
            screen: input.rolesOnly ? "roles" : "home",
            showAll: false,
            counts: null,
            rolesTab: input.canEditStaff ? "staff" : "activity",
        }),
        render: renderSettings,
        on: {
            showAll: (c) => {
                c.state.showAll = true;
            },
            close: (c) => c.done(),
            back: (c) => {
                if (c.state.rolesOnly) c.done();
                else c.state.screen = "home";
            },
            // Back from another menu: what it changed shows on the overview.
            ...Object.fromEntries(
                SETTINGS_MENUS.map((menu) => [
                    `menu:${menu}`,
                    async (c: Ctx) => {
                        await deps.openMenu(menu, c);
                        Object.assign(c.state, await deps.reload());
                    },
                ]),
            ),
            guide: async (c) => {
                await deps.openGuide(c);
                Object.assign(c.state, await deps.reload());
            },
            "edit:advanced": goTo("advanced"),
            "edit:roles": goTo("roles"),
            "edit:channels": goTo("channels"),
            "edit:autodelete": goTo("autodelete"),
            "edit:counter": async (c) => {
                c.state.counts = await deps.counts(c.state.guildId);
                c.state.screen = "counter";
            },
            "edit:logs": goTo("logs"),
            "back:autodelete": goTo("autodelete"),
            "ad:what": goTo("autodeleteWhat"),

            "edit:activity": async (c) => {
                const values = await c.modal({
                    title: "Activity times",
                    text: [
                        "Every valid macro message is part of a **session**.",
                        "- **Session gap**: a message that arrives within this time stays in the same session. If none arrives, the session ends and the next message starts a new one.",
                        "- **Idle after**: minutes without macroing, counted from the end of a session, before they show as idle.",
                        "- **Inactive after**: hours without macroing since their last session ended, before they show as inactive.",
                        "",
                        "Leave a field empty to use the default. The minimum is 5 minutes for the first two, and 1 hour for inactive.",
                    ].join("\n"),
                    fields: [
                        {
                            key: "gap",
                            label: "Session gap, minutes (default 20)",
                            placeholder: "20",
                            value: String(Math.round(c.state.gapS / 60)),
                            required: false,
                            maxLength: 12,
                        },
                        {
                            key: "idle",
                            label: "Idle after session end, minutes (default 30)",
                            placeholder: "30",
                            value: String(Math.round(c.state.idleS / 60)),
                            required: false,
                            maxLength: 12,
                        },
                        {
                            key: "inactive",
                            label: "Inactive after session, hours (default 24)",
                            placeholder: "24",
                            value: String(Math.round(c.state.inactiveS / 3600)),
                            required: false,
                            maxLength: 12,
                        },
                    ],
                });
                if (!values) return;
                const gap = fieldSeconds(values.gap, "m", DEFAULT_GAP_S);
                const idle = fieldSeconds(values.idle, "m", DEFAULT_IDLE_S);
                const inactive = fieldSeconds(values.inactive, "h", DEFAULT_INACTIVE_S);
                if (gap === undefined || idle === undefined || inactive === undefined) {
                    const field = gap === undefined ? "Session gap" : idle === undefined ? "Idle after" : "Inactive after";
                    await c.notify(`${field} isn't a valid time. Try \`45\` or \`1h 30m\`.`);
                    return;
                }
                const { minGapS, minIdleS, minInactiveS } = settings.activity;
                if (gap < minGapS || idle < minIdleS || inactive < minInactiveS) {
                    const [field, min] =
                        gap < minGapS
                            ? ["Session gap", "5 minutes"]
                            : idle < minIdleS
                              ? ["Idle after", "5 minutes"]
                              : ["Inactive after", "1 hour"];
                    await c.notify(`${field} must be at least ${min}.`);
                    return;
                }
                await deps.updateThresholds(c.state.guildId, gap, idle, inactive);
                Object.assign(c.state, { gapS: gap, idleS: idle, inactiveS: inactive });
            },

            ...Object.fromEntries(
                STATUSES.map(({ status }) => [
                    `role:${status}`,
                    async (c: Ctx) => {
                        const roleId = c.values[0] ?? null;
                        if (roleId && !deps.canAssignRole(roleId)) {
                            await c.notify("I can't give that role - it's above my highest role.");
                            return;
                        }
                        const refusal = roleId ? await deps.handOutProblem?.(c.user.id, roleId) : null;
                        if (refusal) {
                            await c.notify(refusal);
                            return;
                        }
                        if (roleId) await deps.recordRolePick?.(c.user.id, roleId);
                        await deps.setGuildRoleForStatus(c.state.guildId, status, roleId);
                        c.state.roles = { ...c.state.roles, [status]: roleId };
                        const danger = roleId ? deps.roleDanger?.(roleId) : null;
                        if (danger) await c.notify(danger);
                    },
                ]),
            ),

            "roles:staff": (c) => {
                if (c.state.canEditStaff) c.state.rolesTab = "staff";
            },
            "roles:activity": (c) => {
                c.state.rolesTab = "activity";
            },
            ...Object.fromEntries(
                (["admin", "mod"] as const).map((level) => [
                    `staff:${level}`,
                    async (c: Ctx) => {
                        if (!(await deps.isAdministrator(c.user.id))) {
                            await c.notify("Only members with Discord's Administrator permission can change this.");
                            return;
                        }
                        // The everyone role has the server's own id.
                        if (c.values.includes(c.state.guildId)) {
                            await c.notify("That role is everyone. Pick another one.");
                            return;
                        }
                        const problem = accessProblem(await deps.saveStaffRoles(level, c.values));
                        c.state.staffRoles = { ...c.state.staffRoles, [level]: [...c.values] };
                        if (problem) await c.notify(problem);
                    },
                ]),
            ),

            /** Fills the open tab's empty selects. Each role is saved as it's made, so a failure halfway leaves none unused. */
            "roles:create": async (c) => {
                const s = c.state;
                const staff = s.rolesTab === "staff";
                if (staff && !(await deps.isAdministrator(c.user.id))) {
                    await c.notify("Only members with Discord's Administrator permission can change this.");
                    return;
                }
                const made: string[] = [];
                let failed = false;
                let taken = false;
                const unused: string[] = [];
                const hidden = new Set<string>();
                /** Makes a role and saves it. False ends the loop: Discord refused. */
                const fill = async (kind: MacroRole, save: (id: string) => Promise<boolean>): Promise<boolean> => {
                    const id = await deps.createRole(kind).catch(() => null);
                    failed = !id;
                    if (!id) return false;
                    if (await save(id)) made.push(`<@&${id}>`);
                    else {
                        // Another admin picked one while this menu was open: theirs stays.
                        taken = true;
                        await deps.deleteRole(id).catch(() => unused.push(`<@&${id}>`));
                    }
                    return true;
                };
                if (staff) {
                    for (const level of emptyStaffLevels(s)) {
                        const go = await fill(level, async (id) => {
                            const blocked = await deps.fillStaffRole(level, id);
                            if (!blocked) return false;
                            for (const channelId of blocked) hidden.add(channelId);
                            s.staffRoles = { ...s.staffRoles, [level]: [id] };
                            return true;
                        });
                        if (!go) break;
                    }
                } else {
                    for (const status of emptyStatuses(s)) {
                        const go = await fill(status, async (id) => {
                            if (!(await deps.fillStatusRole(status, id))) return false;
                            s.roles = { ...s.roles, [status]: id };
                            return true;
                        });
                        if (!go) break;
                    }
                }
                if (taken) {
                    const { roles, staffRoles } = await deps.reload();
                    Object.assign(s, { roles, staffRoles });
                }
                const lines = [
                    made.length > 0
                        ? `Created ${made.join(" ")}. The names just make them easy to find, so rename them if you like.`
                        : null,
                    failed
                        ? `I couldn't create ${made.length > 0 ? "the rest" : "them"}. Give me the Manage Roles permission, or pick the roles.`
                        : null,
                    taken ? "Another admin already picked a role here, so I kept theirs." : null,
                    unused.length > 0 ? `I couldn't delete ${unused.join(" ")}, which nothing uses. You can delete it.` : null,
                    accessProblem([...hidden]),
                ].filter(Boolean);
                if (lines.length > 0) await c.notify(lines.join("\n"));
            },

            categories: async (c) => {
                const { guildId, categoryIds } = c.state;
                const next = c.values;
                for (const id of next.filter((v) => !categoryIds.includes(v))) await deps.insertCategory(guildId, id);
                for (const id of categoryIds.filter((v) => !next.includes(v))) await deps.deleteCategory(guildId, id);
                c.state.categoryIds = [...next];
            },
            autocreate: async (c) => {
                const enabled = !c.state.autoCreateCategories;
                await deps.updateAutoCreateCategories(c.state.guildId, enabled);
                c.state.autoCreateCategories = enabled;
            },

            "ad:toggle": async (c) => {
                const enabled = !c.state.autoDelete;
                await deps.setGuildFlag(c.state.guildId, "AUTO_DELETE_ENABLED", enabled);
                c.state.autoDelete = enabled;
            },
            "ad:after": async (c) => {
                const values = await c.modal({
                    title: "Auto-delete after",
                    fields: [
                        {
                            key: "after",
                            label: "Hours inactive",
                            placeholder: formatHours(c.state.deleteAfterS),
                            required: true,
                            maxLength: 12,
                        },
                    ],
                });
                if (!values) return;
                const seconds = parseDuration(values.after ?? "", "h");
                if (seconds === null) {
                    await c.notify("That isn't a valid time. Try `72` or `3d`.");
                    return;
                }
                await deps.setAutoDeleteHours(c.state.guildId, seconds);
                c.state.deleteAfterS = seconds;
            },
            "what:unlink": async (c) => {
                await deps.setGuildFlag(c.state.guildId, "CLEAR_PROFILE_ON_AUTODELETE", false);
                Object.assign(c.state, { clearProfileOnAutoDelete: false, screen: "autodelete" });
            },
            "what:wipe": async (c) => {
                await deps.setGuildFlag(c.state.guildId, "CLEAR_PROFILE_ON_AUTODELETE", true);
                Object.assign(c.state, { clearProfileOnAutoDelete: true, screen: "autodelete" });
            },

            counter: async (c) => {
                const channelId = c.values[0];
                if (channelId) await deps.updateCounterChannel(c.state.guildId, channelId);
                else await deps.clearCounterChannel(c.state.guildId);
                c.state.counterChannelId = channelId ?? null;
            },
            refresh: async (c) => {
                if (!c.state.counterChannelId) {
                    await c.notify("Pick a channel first.");
                    return;
                }
                await c.notify(await deps.forceCounterUpdate(c.state.guildId));
                c.state.counts = await deps.counts(c.state.guildId);
            },

            logs: async (c) => {
                const channelId = c.values[0];
                if (channelId) await deps.setLogChannel(c.state.guildId, channelId);
                else await deps.clearLogChannel(c.state.guildId);
                c.state.logChannelId = channelId ?? null;
            },
            "logs:test": async (c) => {
                if (!c.state.logChannelId) {
                    await c.notify("Pick a channel first.");
                    return;
                }
                await c.notify(await deps.sendLogTest(c.state.guildId));
            },

            reset: async (c) => {
                const values = await c.modal({
                    title: "Reset all settings",
                    text: "Activity times, activity roles, macro channel categories, auto-delete, the live counter and the log channel go back to their defaults. Staff roles, members, channels and forwards stay.",
                    fields: [{ key: "confirm", label: "Type reset to confirm", placeholder: "reset", required: true, maxLength: 10 }],
                });
                if (!values) return;
                if ((values.confirm ?? "").trim().toLowerCase() !== "reset") {
                    await c.notify("Nothing was reset. Type `reset` to confirm.");
                    return;
                }
                await deps.resetGuildConfig(c.state.guildId);
                for (const flag of ["AUTO_DELETE_ENABLED", "CLEAR_PROFILE_ON_AUTODELETE"] as const) {
                    await deps.setGuildFlag(c.state.guildId, flag, FLAG_DEFINITIONS[flag].default);
                }
                Object.assign(c.state, await deps.reload(), { screen: "home", showAll: false, counts: null });
            },
        },
    });
}
