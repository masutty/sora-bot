import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { STAFF_ACCESS, staffAccess } from "../services/staff.service";
import { networkMenuFor } from "../views/network-menu.open";

export default defineCommand({
    name: "network",
    description: "Join and manage this server's place in the Network.",
    category: CommandCategory.ADMIN,
    showOnHelp: true,
    adminOnly: true,
    staff: staffAccess(() => false),
    access: STAFF_ACCESS,
    guildOnly: true,

    options: new SlashCommandBuilder().setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async run(ctx) {
        await ctx.defer({ ephemeral: true });
        await ctx.open(networkMenuFor(ctx.client, ctx.guild), undefined);
    },
});
