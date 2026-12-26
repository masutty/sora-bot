import { SlashCommandBuilder } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { answerRequest, linkTo, typedText } from "../services/answer";
import { settings } from "../settings";
import { confirmation, listDoor } from "../views/reminder.messages";

export default defineCommand({
    name: "remindme",
    description: "Get a DM from me at the time you pick.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    userInstall: true,
    options: new SlashCommandBuilder()
        .addStringOption((o) =>
            o.setName("when").setDescription("Like 4h 10m, tomorrow 11:00 or 25/12 18:00.").setRequired(true).setMaxLength(100),
        )
        .addStringOption((o) => o.setName("what").setDescription("What to remind you of.").setMaxLength(settings.maxText)),
    async run(ctx) {
        const isPrefix = ctx.raw.kind === "prefix";
        const when = ctx.raw.kind === "prefix" ? typedText(ctx.raw.message, ctx.invokePrefix) : ctx.args.getString("when", true);
        if (!when) {
            await ctx.replyUsage();
            return;
        }
        if (isPrefix && /^list$/i.test(when)) {
            await ctx.reply(listDoor());
            return;
        }
        const what = isPrefix ? "" : (ctx.args.getString("what") ?? "");
        const answer = await answerRequest(ctx, { kind: "remind", when, what, link: linkTo(ctx) });
        if (answer?.kind === "remind") await ctx.reply(confirmation(answer.id, answer.at), { ephemeral: !isPrefix });
    },
});
