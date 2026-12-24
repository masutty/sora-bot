import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import type { HandlerContext, ViewDefinition } from "@/define";
import { getGuildFlags } from "../repository/flags.repository";
import { staffLevelOf } from "../services/staff.service";
import { defaultFlagsDeps, flagsView } from "./flags.view";
import { defaultForwardsDeps, forwardsView } from "./forwards.view";
import { type GuideInput, type GuideMenu, type GuideState, guideView, MODERATOR_MENUS, withGuideBack } from "./guide.view";
import { defaultMemberAdminDeps, memberAdminView } from "./member-admin.view";
import { loadQuotaStatsInput } from "./quota-report.open";
import { quotaStatsView } from "./quota-report.view";
import { defaultQuotasDeps, loadQuotasInput, quotasView } from "./quotas.view";
import { defaultSettingsDeps, loadSettingsInput, settingsView } from "./settings.view";
import { defaultSetupDeps, type SetupInput, type SetupState, setupView } from "./setup.view";
import { shopAdminView } from "./shop-admin.view";
import { reviewQueueFor } from "./vote-review.open";

const NO_ACCESS = "You no longer have access to this.";

/** The setup and the guide open each other, so both are wired here. */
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
            if (level === "admin" || (level === "mod" && MODERATOR_MENUS.includes(menu))) await MENUS[menu](client, guild, c);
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
                withGuideBack(
                    memberAdminView(member, defaultMemberAdminDeps(client, guild, member, c.user.id), { limited: level !== "admin" }),
                ),
                undefined,
            );
        },
    });
}

type AnyContext = Pick<HandlerContext<unknown, void>, "open" | "user">;

async function openRoles(client: BotClient, guild: Guild, c: AnyContext): Promise<void> {
    await c.open(settingsView(defaultSettingsDeps(client, guild)), { ...(await loadSettingsInput(guild, c.user.id)), rolesOnly: true });
}

/** Menus with their own Close go back to the guide with it; the others get a "Back to guide" button. */
const MENUS: Record<GuideMenu, (client: BotClient, guild: Guild, c: AnyContext) => Promise<unknown>> = {
    setup: (client, guild, c) => c.open(setupFor(client, guild), { fromGuide: true }),
    forwarding: (client, guild, c) => c.open(forwardsView(defaultForwardsDeps(client, guild)), {}),
    roles: openRoles,
    settings: async (client, guild, c) =>
        c.open(settingsView(defaultSettingsDeps(client, guild)), await loadSettingsInput(guild, c.user.id)),
    quotas: async (client, guild, c) =>
        c.open(withGuideBack(quotasView(defaultQuotasDeps(client, guild))), await loadQuotasInput(guild.id)),
    flags: async (_client, guild, c) =>
        c.open(withGuideBack(flagsView(defaultFlagsDeps)), { guildId: guild.id, flags: await getGuildFlags(guild.id) }),
    shop: async (client, guild, c) => {
        // Lazy: the real repositories load only when the shop menu opens.
        const { defaultShopAdminDeps } = await import("../services/shop-admin-deps.service");
        return c.open(shopAdminView(defaultShopAdminDeps(client, guild)), undefined);
    },
    review: (client, guild, c) =>
        c.open(withGuideBack(reviewQueueFor(client, guild, c.user.id)), { guildId: guild.id, viewerId: c.user.id }),
    quotasToday: async (_client, guild, c) => c.open(withGuideBack(quotaStatsView), await loadQuotaStatsInput(guild)),
};
