import { SlashCommandBuilder } from "discord.js";
import { type CommandContext, defineCommand, UserFacingError } from "@/define";
import { CommandCategory } from "@/types";
import { createLimiter, type Limiter, QueueFullError } from "@/utils/limiter";
import { toGif } from "../services/gif.service";
import { download, fromAttachment, fromMessage } from "../services/image-source.service";
import { settings } from "../settings";

const encodes = createLimiter(settings.encodeQueue);
const BUSY = "I'm converting other images right now. Try again in a minute.";

/** Each template is a subcommand: image bytes in, file bytes out. */
export async function runMake(ctx: CommandContext, queue: Limiter = encodes): Promise<void> {
    const { raw } = ctx;
    const source =
        raw.kind === "slash" ? fromAttachment(raw.interaction.options.getAttachment("image", true)) : await fromMessage(raw.message);
    // Never on prefix: "ephemeral" there deletes the reply later, and a favorited GIF dies with its message.
    const ephemeral = raw.kind === "slash" && (ctx.args.getBoolean("ephemeral") ?? false);

    // Before the defer, so the refusal is private even when the GIF would be public.
    if (queue.isFull) throw new UserFacingError(BUSY);
    await ctx.defer({ ephemeral });
    // The download waits its turn too, so a waiting image takes no memory.
    const gif = await queue
        .run(async () => toGif(await download(source)))
        .catch((err) => {
            throw err instanceof QueueFullError ? new UserFacingError(BUSY) : err;
        });
    // A bare attachment, no embed: that is what Discord shows the favorite star on.
    await ctx.reply({ files: [{ attachment: gif, name: `${source.name}.gif` }] });
}

export default defineCommand({
    name: "make",
    description: "Make something out of an image.",
    category: CommandCategory.FUN,
    showOnHelp: true,

    options: new SlashCommandBuilder().addSubcommand((sub) =>
        sub
            .setName("gif")
            .setDescription("Turn an image into a GIF you can favorite.")
            .addAttachmentOption((o) => o.setName("image").setDescription("The image").setRequired(true))
            .addBooleanOption((o) => o.setName("ephemeral").setDescription("Only you see it (slash only)")),
    ),

    subcommandCooldowns: { gif: settings.gifCooldown },

    run: (ctx) => runMake(ctx),
});
