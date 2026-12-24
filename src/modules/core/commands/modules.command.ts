import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { slashSync } from "@/core/command/slash-sync";
import { setModuleEnabled } from "@/core/modules/module-settings";
import { defineCommand, isModuleEnabled } from "@/define";
import { CommandCategory } from "@/types";
import { moduleRows, modulesView } from "../views/modules.view";

export default defineCommand({
    name: "modules",
    description: "Turn my modules on or off in this server.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    adminOnly: true,
    guildOnly: true,

    options: new SlashCommandBuilder().setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async run(ctx) {
        const guildId = ctx.guild.id;
        const view = modulesView(moduleRows(ctx.client.cogs.values()), {
            isEnabled: (module) => isModuleEnabled(guildId, module),
            async setEnabled(module, enabled) {
                await setModuleEnabled(guildId, module, enabled);
                slashSync(ctx.client).requestSync(guildId);
            },
        });
        await ctx.open(view, undefined);
    },
});
