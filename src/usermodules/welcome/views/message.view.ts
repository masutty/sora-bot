import { ContainerBuilder, MessageFlags } from "discord.js";
import { expand, truncate } from "../services/template.service";
import { settings } from "../settings";
import type { MessageConfig, Person, ServerInfo } from "../types";

export type BuiltMessage = { content: string } | { components: ContainerBuilder[]; flags: MessageFlags.IsComponentsV2 };

/** The one builder behind the real message, the test and the preview. The caller sets `allowedMentions`. */
export function buildMessage(
    config: MessageConfig,
    person: Person,
    server: ServerInfo,
    maxLength = Number.POSITIVE_INFINITY,
): BuiltMessage {
    const text = expand(config.template ?? settings.defaultTemplates[config.kind], person, server);
    if (config.style === "plain") return { content: truncate(text, Math.min(maxLength, settings.maxPlainLength)) };

    const content = truncate(text, Math.min(maxLength, settings.maxContainerLength));
    const container = new ContainerBuilder().setAccentColor(config.accentColor ?? settings.defaultColors[config.kind]);
    if (config.showAvatar) {
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(content))
                .setThumbnailAccessory((thumbnail) => thumbnail.setURL(person.avatarUrl)),
        );
    } else {
        container.addTextDisplayComponents((td) => td.setContent(content));
    }
    const { imageUrl } = config;
    if (imageUrl) container.addMediaGalleryComponents((gallery) => gallery.addItems((item) => item.setURL(imageUrl)));
    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}
