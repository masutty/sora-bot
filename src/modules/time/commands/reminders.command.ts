import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { listDoor } from "../views/reminder.messages";
import { remindersView } from "../views/reminders.view";

export default defineCommand({
    name: "reminders",
    description: "See and cancel your reminders.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    userInstall: true,
    async run(ctx) {
        // A prefix answer is public, even an "ephemeral" one, so the list never goes there.
        if (ctx.raw.kind === "prefix") await ctx.reply(listDoor());
        else await ctx.open(remindersView(), { userId: ctx.user.id }, { ephemeral: true });
    },
});
