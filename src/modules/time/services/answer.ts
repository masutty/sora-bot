import { InteractionContextType, type Message } from "discord.js";
import type { CommandContext } from "@/define";
import { zoneDoor } from "../views/reminder.messages";
import { zoneModal } from "../views/zone.form";
import { type Answer, holdRequest, type Request, readRequest } from "./requests";

/** Reads and does what a command asked. Null when it has to wait for the time zone form, which goes on from there. */
export async function answerRequest(ctx: CommandContext, request: Request): Promise<Answer | null> {
    const read = await readRequest(request, ctx.user.id);
    if (read === "zone") {
        holdRequest(ctx.user.id, request);
        if (ctx.raw.kind === "slash") await ctx.raw.interaction.showModal(zoneModal());
        else await ctx.reply(zoneDoor());
        return null;
    }
    // After the form's turn, since Discord takes a form only as the first answer. The DM check can be slow.
    if (ctx.raw.kind === "slash") await ctx.defer({ ephemeral: true });
    return read(ctx.client);
}

/** What was typed after the command's name, as it was: the arguments lose quotes and line breaks. */
export const typedText = (message: Message, prefix: string) =>
    message.content
        .slice(prefix.length)
        .trim()
        .replace(/^\S+\s*/, "");

/** Where the reminder was asked. Nothing for the bot's own DM, where it arrives. */
export function linkTo({ raw }: CommandContext): string | null {
    if (raw.kind === "prefix") return raw.message.url;
    const { guildId, channelId, context } = raw.interaction;
    return context === InteractionContextType.BotDM ? null : `https://discord.com/channels/${guildId ?? "@me"}/${channelId}`;
}
