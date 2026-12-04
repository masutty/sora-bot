import { ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { NO_PINGS } from "@/utils/format";
import { CHOOSE_ID } from "../components/choose.component";

/** The message members use: a title and the Choose roles button. */
export function postPayload() {
    const container = new ContainerBuilder().setAccentColor(0x5865f2).addTextDisplayComponents((td) => td.setContent("**Vanity roles**"));
    container.addActionRowComponents((row) =>
        row.addComponents(new ButtonBuilder().setCustomId(CHOOSE_ID).setLabel("Choose roles").setStyle(ButtonStyle.Secondary)),
    );
    return { flags: MessageFlags.IsComponentsV2 as const, components: [container], allowedMentions: NO_PINGS };
}
