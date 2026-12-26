import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { defineCommand, UserFacingError } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter } from "@/utils/format";
import { invalidatePrefixCache, updateGuildPrefix } from "../../../database/guild.repository";

export default defineCommand({
    name: "setprefix",
    description: "Defines my prefix on this server!",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    adminOnly: true,
    guildOnly: true,

    options: new SlashCommandBuilder()
        .addStringOption((opt) => opt.setName("prefix").setDescription("New prefix").setRequired(true).setMaxLength(5))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async run(ctx) {
        const newPrefix = ctx.args.getString("prefix")?.trim();
        if (!newPrefix) {
            await ctx.replyUsage();
            return;
        }
        if (!/^\S{1,5}$/.test(newPrefix)) throw new UserFacingError("Invalid prefix (1-5 characters, no spaces).");

        await updateGuildPrefix(ctx.guild.id, newPrefix);
        invalidatePrefixCache(ctx.guild.id);
        await ctx.reply(EmbedFormatter.success(`Prefix updated to \`${newPrefix}\`.`));
    },
});
