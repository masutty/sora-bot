import { SlashCommandBuilder } from "discord.js";
import { type CommandContext, defineCommand, ownerGuard } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { applyPatch, defaultPatchDeps, PATCHES, type PatchDeps } from "../services/patches.service";
import { patchesView } from "../views/patches.view";

export function buildPatchOptions() {
    return (
        new SlashCommandBuilder()
            // Hides it from everyone but administrators in the slash list. `botOwnerOnly` is what refuses them.
            .setDefaultMemberPermissions(0)
            .addStringOption((o) =>
                o
                    .setName("patch")
                    .setDescription("The patch to apply (leave empty to open the menu)")
                    .addChoices(PATCHES.map(({ name }) => ({ name, value: name }))),
            )
            .addStringOption((o) => o.setName("data").setDescription("What the patch needs, like a server ID"))
    );
}

export async function runPatch(ctx: CommandContext, deps: PatchDeps): Promise<void> {
    const name = ctx.args.getString("patch");
    if (!name) {
        await ctx.open({ ...patchesView(deps), allowed: ownerGuard }, undefined, { ephemeral: true });
        return;
    }
    await ctx.defer({ ephemeral: true });
    const text = await applyPatch(name, ctx.args.getString("data"), deps);
    await ctx.reply({ ...EmbedFormatter.success(text), allowedMentions: NO_PINGS });
}

export default defineCommand({
    name: "patch",
    description: "Apply a one-time fix.",
    category: CommandCategory.ADMIN,
    botOwnerOnly: true,
    guildOnly: true,
    showOnHelp: false,
    options: buildPatchOptions(),

    async run(ctx) {
        await runPatch(ctx, defaultPatchDeps(ctx.client));
    },
});
