import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { NO_PINGS } from "@/utils/format";
import { sendRefusal } from "../repository/feedback.repository";
import { feedbackForm, refusalText, refused } from "../services/form";
import { buildInvitation } from "../views/invitation.view";

export default defineCommand({
    name: "feedback",
    description: "Report a bug or send an idea.",
    category: CommandCategory.GENERAL,
    showOnHelp: true,
    async run(ctx) {
        if (ctx.raw.kind === "prefix") {
            await ctx.reply({ ...buildInvitation(), allowedMentions: NO_PINGS });
            return;
        }
        const refusal = await sendRefusal(ctx.user.id);
        if (refusal) await ctx.reply(refused(refusalText(refusal)), { ephemeral: true });
        else await ctx.raw.interaction.showModal(feedbackForm());
    },
});
