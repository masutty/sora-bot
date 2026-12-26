import { ContainerBuilder, MessageFlags } from "discord.js";
import { defineCommand } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter } from "@/utils/format";

export default defineCommand({
    name: "ping",
    description: "Checks bot latency.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,

    async run(ctx) {
        const sent = await ctx.reply(EmbedFormatter.plain("Calculating..."));
        const roundtrip = sent.createdTimestamp - ctx.createdTimestamp;
        await ctx.editReply(buildPong(roundtrip, ctx.client.ws.ping));
    },
});

function buildPong(roundtrip: number, ws: number) {
    const container = new ContainerBuilder()
        .setAccentColor(0x5865f2)
        .addTextDisplayComponents((td) => td.setContent(`### 🏓 Pong!\n- **Roundtrip:** ${roundtrip}ms\n- **WebSocket:** ${ws}ms`));
    return { components: [container], flags: MessageFlags.IsComponentsV2 as const };
}
