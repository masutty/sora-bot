import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from "discord.js";
import { EmbedFormatter } from "@/utils/format";
import { MEMBER_PREFIX } from "../constants";

/** A form needs a click, so the prefix command answers with a button. */
export function buildInvitation() {
    const send = new ButtonBuilder().setCustomId(`${MEMBER_PREFIX}:new`).setLabel("Send feedback").setStyle(ButtonStyle.Primary);
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: [
            ...EmbedFormatter.plain("Found a bug or have an idea? Tell us about it.").components,
            new ActionRowBuilder<ButtonBuilder>().addComponents(send),
        ],
    };
}
