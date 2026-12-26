import { SlashCommandBuilder } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { answerRequest, typedText } from "../services/answer";
import { preferencesDoor, timeMessage } from "../views/reminder.messages";
import { timeView } from "../views/time.view";

export default defineCommand({
    name: "time",
    description: "Get a time as a Discord timestamp to copy.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    userInstall: true,
    options: new SlashCommandBuilder().addStringOption((o) =>
        o.setName("when").setDescription("Like +10h, tomorrow 11:00 or 25/12 18:00 UTC-3. Empty is now.").setMaxLength(100),
    ),
    async run(ctx) {
        const text = ctx.raw.kind === "prefix" ? typedText(ctx.raw.message, ctx.invokePrefix) : (ctx.args.getString("when") ?? "");
        if (ctx.raw.kind === "prefix" && /^preferences?$/i.test(text)) {
            await ctx.reply(preferencesDoor());
            return;
        }
        const answer = await answerRequest(ctx, { kind: "time", text });
        if (answer?.kind !== "time") return;
        if (ctx.raw.kind === "prefix") await ctx.reply(timeMessage(answer.ms, answer.prefs.formats));
        else await ctx.open(timeView(), answer, { ephemeral: true });
    },
});
