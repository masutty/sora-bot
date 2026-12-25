import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import type { HandlerContext, ViewDefinition } from "@/define";
import { getGuildFlags } from "../repository/flags.repository";
import { staffLevelOf } from "../services/staff.service";
import { defaultFlagsDeps, flagsView } from "./flags.view";
import { defaultForwardsDeps, forwardsView } from "./forwards.view";
import { closeAs, type GuideInput, type GuideMenu, type GuideState, guideView, MODERATOR_MENUS, withBack } from "./guide.view";
import { defaultLinkCategoryDeps, linkCategoryView } from "./link-category.view";
import { defaultMemberAdminDeps, memberAdminView } from "./member-admin.view";
import { loadQuotaStatsInput } from "./quota-report.open";
import { quotaStatsView } from "./quota-report.view";
import { defaultQuotasDeps, loadQuotasInput, quotasView } from "./quotas.view";
import {
    defaultSettingsDeps,
    loadSettingsInput,
    type SettingsInput,
    type SettingsMenu,
    type SettingsState,
    settingsView,
} from "./settings.view";
import { defaultSetupDeps, type SetupInput, type SetupState, setupView } from "./setup.view";
import { shopAdminView } from "./shop-admin.view";
import { reviewQueueFor } from "./vote-review.open";

const NO_ACCESS = "You no longer have access to this.";

/** The setup, the settings and the guide open each other, so all are wired here. */
export function setupFor(client: BotClient, guild: Guild): ViewDefinition<SetupState, void, SetupInput> {
    return setupView(
        defaultSetupDeps(client, guild, {
            openRoles: (c) => openRoles(client, guild, c),
            openGuide: async (c) => {
                await c.open(guideFor(client, guild), { level: "admin" });
            },
        }),
    );
}

export function guideFor(client: BotClient, guild: Guild): ViewDefinition<GuideState, void, GuideInput> {
    return guideView({
        openMenu: async (menu, c) => {
            const level = await staffLevelOf(guild, c.user.id);
            if (level === "admin" || (level === "mod" && MODERATOR_MENUS.includes(menu)))
                await MENUS[menu](client, guild, c, "Back to guide");
            else await c.notify(NO_ACCESS);
        },
        openMember: async (discordUserId, c) => {
            const level = await staffLevelOf(guild, c.user.id);
            if (!level) {
                await c.notify(NO_ACCESS);
                return;
            }
            const member = await guild.members.fetch(discordUserId).catch(() => null);
            if (!member) {
                await c.notify("That user isn't in this server.");
                return;
            }
            await c.open(
                withBack(
                    memberAdminView(member, defaultMemberAdminDeps(client, guild, member, c.user.id), { limited: level !== "admin" }),
                    "Back to guide",
                ),
                undefined,
            );
        },
    });
}

export function settingsFor(client: BotClient, guild: Guild): ViewDefinition<SettingsState, void, SettingsInput> {
    return settingsView(
        defaultSettingsDeps(client, guild, {
            openMenu: async (menu, c) => {
                if ((await staffLevelOf(guild, c.user.id)) === "admin") await MENUS[menu](client, guild, c, "Back to settings");
                else await c.notify(NO_ACCESS);
            },
            openGuide: async (c) => {
                await c.open(guideFor(client, guild), { level: "admin", fromSettings: true });
            },
        }),
    );
}

type AnyContext = Pick<HandlerContext<unknown, void>, "open" | "user">;

async function openRoles(client: BotClient, guild: Guild, c: AnyContext): Promise<void> {
    await c.open(settingsFor(client, guild), { ...(await loadSettingsInput(guild, c.user.id)), rolesOnly: true });
}

/** `back` labels the way out: the menu's own Close, or a button added to the menus without one. */
const MENUS: Record<GuideMenu | SettingsMenu, (client: BotClient, guild: Guild, c: AnyContext, back: string) => Promise<unknown>> = {
    setup: (client, guild, c) => c.open(setupFor(client, guild), { fromGuide: true }),
    forwarding: (client, guild, c, back) => c.open(closeAs(forwardsView(defaultForwardsDeps(client, guild)), back), {}),
    settings: async (client, guild, c) =>
        c.open(settingsFor(client, guild), { ...(await loadSettingsInput(guild, c.user.id)), fromGuide: true }),
    quotas: async (client, guild, c, back) =>
        c.open(withBack(quotasView(defaultQuotasDeps(client, guild)), back), await loadQuotasInput(guild.id)),
    flags: async (_client, guild, c, back) =>
        c.open(withBack(flagsView(defaultFlagsDeps), back), { guildId: guild.id, flags: await getGuildFlags(guild.id) }),
    shop: async (client, guild, c, back) => {
        // Lazy: the real repositories load only when the shop menu opens.
        const { defaultShopAdminDeps } = await import("../services/shop-admin-deps.service");
        return c.open(closeAs(shopAdminView(defaultShopAdminDeps(client, guild)), back), undefined);
    },
    linkCategory: (client, guild, c, back) => c.open(linkCategoryView(defaultLinkCategoryDeps(client, guild, c.user.id)), { back }),
    review: (client, guild, c, back) =>
        c.open(withBack(reviewQueueFor(client, guild, c.user.id), back), { guildId: guild.id, viewerId: c.user.id }),
    quotasToday: async (_client, guild, c, back) => c.open(withBack(quotaStatsView, back), await loadQuotaStatsInput(guild)),
};
