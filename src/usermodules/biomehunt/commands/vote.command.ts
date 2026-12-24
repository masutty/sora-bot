import { SlashCommandBuilder } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { STAFF_ACCESS, staffAccess } from "../services/staff.service";
import { checkVoteChoices, openReviewQueue, openVoteReview, requireVoteIdOfMessage } from "../views/vote-review.open";

/**
 * `vote review <id>` opens that vote's review. On prefix, a reply to a forward or Mirror without an id opens the
 * vote of that message. With neither, the review queue opens.
 */
export default defineCommand({
    name: "vote",
    description: "Review rare-find votes.",
    category: CommandCategory.ADMIN,
    showOnHelp: true,
    adminOnly: true,
    staff: staffAccess(() => true),
    access: STAFF_ACCESS,
    guildOnly: true,
    onMissingSubcommand: "run",

    options: new SlashCommandBuilder().addSubcommand((s) =>
        s
            .setName("review")
            .setDescription("See who voted on a rare find and mark it real or fake.")
            .addStringOption((o) => o.setName("id").setDescription("A recent rare find, or the Vote id on its post").setAutocomplete(true)),
    ),

    async executeAutocomplete(interaction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name !== "id" || !interaction.guild) return interaction.respond([]);
        await interaction.respond(await checkVoteChoices(interaction.guild, focused.value));
    },

    async run(ctx) {
        if (ctx.args.getSubcommand() !== "review") {
            await ctx.replyUsage();
            return;
        }
        const id = ctx.args.getString("id")?.trim();
        if (id) return openVoteReview(ctx, ctx.guild, id);
        const repliedTo = ctx.raw.kind === "prefix" ? ctx.raw.message.reference?.messageId : undefined;
        if (repliedTo) return openVoteReview(ctx, ctx.guild, await requireVoteIdOfMessage(ctx.guild.id, repliedTo));
        await openReviewQueue(ctx, ctx.guild);
    },
});
