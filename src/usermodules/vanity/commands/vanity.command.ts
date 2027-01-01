import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { GuildCommandContext } from "@/core/command/command-context";
import { defineCommand, memberGuard } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { createPanelDeps } from "../services/panel-deps";
import type { VanityService } from "../services/vanity.service";
import { VanityError } from "../types";
import { type PanelDeps, type PanelStart, panelView } from "../views/panel.view";

export interface VanityCommandDeps {
    panel: PanelDeps;
    service: Pick<VanityService, "grant" | "revoke">;
}

const defaultDeps = (ctx: GuildCommandContext): VanityCommandDeps => {
    const panel = createPanelDeps(ctx.client, ctx.guild);
    return { panel, service: panel.service };
};

async function idOf<T extends { id: string }>(value: T | null | Promise<T | null>): Promise<string> {
    const resolved = await value;
    if (!resolved) throw new VanityError("Tell me the member and the role.");
    return resolved.id;
}

const openPanel = (ctx: GuildCommandContext, deps: VanityCommandDeps, start: PanelStart) =>
    ctx.open(
        { ...panelView(deps.panel), allowed: memberGuard(ctx.guild, PermissionFlagsBits.ManageRoles) },
        { guildId: ctx.guild.id, by: ctx.user.id, start },
    );

export async function runVanity(ctx: GuildCommandContext, deps: VanityCommandDeps): Promise<void> {
    const guildId = ctx.guild.id;
    switch (ctx.args.getSubcommand()) {
        case "grant": {
            const userId = await idOf(ctx.args.getUser("member"));
            const roleId = await idOf(ctx.args.getRole("role"));
            const result = await deps.service.grant({ guildId, by: ctx.user.id, userIds: [userId], roleId });
            if (result.kind === "notVanity") return openPanel(ctx, deps, { screen: "makeAsk", roleId, userIds: [userId] });
            await ctx.reply({ ...EmbedFormatter.plain(result.text), allowedMentions: NO_PINGS });
            return;
        }
        case "revoke": {
            const userId = await idOf(ctx.args.getUser("member"));
            const roleId = await idOf(ctx.args.getRole("role"));
            const result = await deps.service.revoke({ guildId, by: ctx.user.id, userIds: [userId], roleId });
            if (result.holding.length)
                return openPanel(ctx, deps, { screen: "revokeAsk", roleId, userIds: result.holding, text: result.text });
            await ctx.reply({ ...EmbedFormatter.plain(result.text), allowedMentions: NO_PINGS });
            return;
        }
        default: {
            const member = await ctx.args.getUser("member");
            return openPanel(ctx, deps, member ? { screen: "member", userId: member.id } : { screen: "home" });
        }
    }
}

const memberAndRole = (s: import("discord.js").SlashCommandSubcommandBuilder) =>
    s
        .addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true))
        .addRoleOption((o) => o.setName("role").setDescription("Role").setRequired(true));

export default defineCommand({
    name: "vanity",
    description: "Roles members turn on and off themselves.",
    category: CommandCategory.ADMIN,
    showOnHelp: true,
    guildOnly: true,
    permissions: [PermissionFlagsBits.ManageRoles],
    onMissingSubcommand: "run",
    options: new SlashCommandBuilder()
        .addSubcommand((s) =>
            s
                .setName("list")
                .setDescription("Open the vanity roles panel, or one member's vanity roles.")
                .addUserOption((o) => o.setName("member").setDescription("Only this member")),
        )
        .addSubcommand((s) => memberAndRole(s.setName("grant").setDescription("Let a member turn a role on and off.")))
        .addSubcommand((s) => memberAndRole(s.setName("revoke").setDescription("Take a vanity role back from a member."))),

    async run(ctx) {
        await runVanity(ctx, defaultDeps(ctx));
    },
});
