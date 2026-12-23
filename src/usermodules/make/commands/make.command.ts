import { SlashCommandBuilder } from "discord.js";
import { type CommandContext, defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { toGif } from "../services/gif.service";
import { download, fromAttachment, fromMessage } from "../services/image-source.service";

/** Each template is a subcommand: image bytes in, file bytes out. */
export async function runMake(ctx: CommandContext): Promise<void> {
    const { raw } = ctx;
    const source =
        raw.kind === "slash" ? fromAttachment(raw.interaction.options.getAttachment("image", true)) : await fromMessage(raw.message);
    // Never on prefix: "ephemeral" there deletes the reply later, and a favorited GIF dies with its message.
    const ephemeral = raw.kind === "slash" && (ctx.args.getBoolean("ephemeral") ?? false);

    await ctx.defer({ ephemeral });
    const gif = await toGif(await download(source));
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

    run: runMake,
});
