import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, EmbedBuilder, MessageFlags } from "discord.js";
import { formatCodeblock, NO_PINGS, unix } from "@/utils/format";
import type { MemberWebhook } from "../services/webhook.service";

export const WEBHOOK_PREFIX = "biomehunt:webhook";

const ACCENT = 0x5865f2;
const WARNING = 0xf0b232;

function payload(container: ContainerBuilder) {
    return { flags: MessageFlags.IsComponentsV2 as const, components: [container], allowedMentions: NO_PINGS };
}

/** `dmId`: the DM the question was asked from, to put the new webhook in it. */
function regenerateRow(userId: number, step: "ask" | "confirm", disabled: boolean, label = "Regenerate", dmId?: string) {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
            .setCustomId(`${WEBHOOK_PREFIX}:${userId}:${step}${dmId ? `:${dmId}` : ""}`)
            .setLabel(label)
            .setStyle(step === "confirm" ? ButtonStyle.Danger : ButtonStyle.Secondary)
            .setDisabled(disabled),
    );
}

/** The member's webhook, with the Regenerate button (disabled while the cooldown runs). */
export function webhookPayload(webhook: MemberWebhook, notes: string[] = []) {
    const next = webhook.nextRegenerationAt;
    const lines = [
        "### Your webhook",
        ...(webhook.gone
            ? [`Your macro can't post in <#${webhook.channelId}> because its webhook was deleted.`]
            : webhook.url === null
              ? [
                    `Your macro already posts in <#${webhook.channelId}>, so there is nothing to change. Another bot made this webhook, so I can't show its link.`,
                ]
              : [`<#${webhook.channelId}>`, formatCodeblock(webhook.url, ""), "- Never share this URL, and only use it in your macro"]),
        ...(next ? [`- You can regenerate it again <t:${unix(next)}:R>`] : []),
        ...notes.map((note) => `- ${note}`),
    ];
    return payload(
        new ContainerBuilder()
            .setAccentColor(ACCENT)
            .addTextDisplayComponents((td) => td.setContent(lines.join("\n")))
            .addActionRowComponents(
                regenerateRow(
                    webhook.userId,
                    "ask",
                    next !== null,
                    webhook.gone || webhook.url === null ? "Make a new webhook" : undefined,
                ),
            ),
    );
}

export function confirmRegenerationPayload(userId: number, dmId?: string) {
    return payload(
        new ContainerBuilder()
            .setAccentColor(WARNING)
            .addTextDisplayComponents((td) =>
                td.setContent(
                    [
                        "### Regenerate your webhook?",
                        "- Your current URL stops working",
                        "- Your macro only works again after you paste the new URL in it",
                        "- You can do this once every 24 hours",
                    ].join("\n"),
                ),
            )
            .addActionRowComponents(regenerateRow(userId, "confirm", false, undefined, dmId)),
    );
}

/** Why a member gets a webhook by DM. `setup` and `regenerated`: they asked for it. The rest was done by the staff, so the DM says what happened. */
export type WebhookDmReason = "setup" | "created" | "linked" | "moved" | "replaced" | "regenerated";

const OLD_INVALID = "Your old webhook is not valid anymore.";

const DM_REASONS: Record<WebhookDmReason, { title: string; text: (channel: string) => string }> = {
    setup: { title: "Your macro channel is ready", text: (channel) => `Your macro will post in ${channel}.` },
    created: { title: "You got a macro channel", text: (channel) => `A staff member created ${channel} for you.` },
    linked: { title: "You got a macro channel", text: (channel) => `A staff member made ${channel} your macro channel.` },
    moved: { title: "Your macro channel changed", text: (channel) => `A staff member moved you to ${channel}. ${OLD_INVALID}` },
    replaced: { title: "You got a new webhook", text: (channel) => `A staff member made a new webhook for ${channel}. ${OLD_INVALID}` },
    regenerated: { title: "You got a new webhook", text: (channel) => `It posts in ${channel}. ${OLD_INVALID}` },
};

/** The DM that hands a member their new webhook. An embed with the server's button below, like the moderation DMs. */
export function webhookDm(
    reason: WebhookDmReason,
    server: { id: string; name: string },
    webhook: { userId: number; channelId: string; url: string },
) {
    const { title, text } = DM_REASONS[reason];
    // Escaped: Discord reads a plain "1." as a list, and leaves a gap below it.
    const lines = [
        `**${title}**`,
        text(`<#${webhook.channelId}>`),
        "",
        "**1\\. Copy your webhook**",
        formatCodeblock(webhook.url, ""),
        "**2\\. Paste it in your macro's webhook setting**",
        "**3\\. Start your macro**",
        "",
        "Don't share your webhook. If it leaks, press Regenerate to get a new one.",
    ];
    const from = new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(`From ${server.name}`.slice(0, 80))
        .setURL(`https://discord.com/channels/${server.id}`);
    const row = regenerateRow(webhook.userId, "ask", false);
    return {
        embeds: [new EmbedBuilder().setColor(ACCENT).setDescription(lines.join("\n"))],
        components: [row.setComponents(from, ...row.components)],
        allowedMentions: NO_PINGS,
    };
}

export function webhookErrorPayload(message: string) {
    return payload(new ContainerBuilder().setAccentColor(0xda373c).addTextDisplayComponents((td) => td.setContent(message)));
}
