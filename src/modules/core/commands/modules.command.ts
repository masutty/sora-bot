import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { modulesFor } from "../views/modules.open";

export default defineCommand({
    name: "modules",
    description: "Turn my modules on or off in this server.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    adminOnly: true,
    guildOnly: true,

    options: new SlashCommandBuilder().setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async run(ctx) {
        await ctx.open(modulesFor(ctx.client, ctx.guild.id), undefined);
    },
});
