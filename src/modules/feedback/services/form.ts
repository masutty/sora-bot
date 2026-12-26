import { ComponentType, MessageFlags, type ModalSubmitInteraction, TextInputStyle } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { clip, quote, tidy } from "@/utils/text";
import { getBuildInfo, versionLabel } from "@/utils/version";
import { MEMBER_PREFIX, TEXT_FIELD } from "../constants";
import type { SendRefusal } from "../repository/feedback.repository";
import { settings } from "../settings";
import { FEEDBACK_TYPES, isFeedbackType, type NewFeedback } from "../types";
import type { Upload } from "./images";

const TYPE_FIELD = "type";
const IMAGES_FIELD = "images";

const textField = (label: string, required = true) => ({
    type: ComponentType.Label as const,
    label,
    component: {
        type: ComponentType.TextInput as const,
        custom_id: TEXT_FIELD,
        style: TextInputStyle.Paragraph,
        required,
        max_length: settings.maxText,
    },
});

/** The form of `/feedback`, or of "Report this" when there is an Error ID. */
export const feedbackForm = (errorId?: string) => ({
    custom_id: errorId ? `${MEMBER_PREFIX}:report:${errorId}` : `${MEMBER_PREFIX}:new`,
    title: errorId ? "Report this error" : "Send feedback",
    components: [
        { type: ComponentType.TextDisplay as const, content: "Your name and server are sent too." },
        ...(errorId
            ? []
            : [
                  {
                      type: ComponentType.Label as const,
                      label: "Type",
                      component: {
                          type: ComponentType.StringSelect as const,
                          custom_id: TYPE_FIELD,
                          required: true,
                          options: Object.entries(FEEDBACK_TYPES).map(([value, name]) => ({ label: value, value, emoji: { name } })),
                      },
                  },
              ]),
        textField(errorId ? "What were you doing?" : "Message"),
        {
            type: ComponentType.Label as const,
            label: "Screenshots",
            component: {
                type: ComponentType.FileUpload as const,
                custom_id: IMAGES_FIELD,
                required: false,
                min_values: 0,
                max_values: settings.maxImages,
            },
        },
    ],
});

export const replyForm = (customId: string, title: string) => ({
    custom_id: customId,
    title: clip(title, 45),
    components: [textField("Message")],
});

/** Closing can come with a last message; without one the member gets no DM. */
export const doneForm = (customId: string) => ({ custom_id: customId, title: "Set to done", components: [textField("Message", false)] });

export const readText = (submit: ModalSubmitInteraction) => tidy(submit.fields.getTextInputValue(TEXT_FIELD)).slice(0, settings.maxText);

export function readForm(submit: ModalSubmitInteraction, client: BotClient, errorId: string | null): NewFeedback & { uploads: Upload[] } {
    const picked = errorId ? "Bug" : submit.fields.getStringSelectValues(TYPE_FIELD)[0];
    const guild = submit.guildId ? client.guilds.cache.get(submit.guildId) : null;
    return {
        userId: submit.user.id,
        username: submit.user.username,
        guildId: submit.guildId,
        guildName: guild?.name ?? null,
        type: isFeedbackType(picked) ? picked : "Other",
        content: readText(submit),
        errorId,
        version: clip(versionLabel(getBuildInfo()), 60),
        uploads: [...(submit.fields.getUploadedFiles(IMAGES_FIELD)?.values() ?? [])],
    };
}

/** `lost`: a text that was not sent, given back so nobody writes it twice. */
export const refused = (message: string, lost?: string) => ({
    ...EmbedFormatter.error(lost ? `${message}\n${quote(lost, 3000)}` : message),
    allowedMentions: NO_PINGS,
});
export const accepted = (message: string) => ({ ...EmbedFormatter.success(message), allowedMentions: NO_PINGS });

/** Any of the above as a new private reply. */
export const privately = <T extends { flags: number }>(payload: T) => ({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });

export const BLOCKED = "You can't send feedback.";
export const FAILED = "Something went wrong. Here is your text:";
export const OFF = "Feedback isn't available right now.";

export function refusalText(refusal: SendRefusal | null): string {
    if (refusal?.kind === "blocked") return BLOCKED;
    const when = refusal ? `<t:${Math.ceil(refusal.until.getTime() / 1000)}:R>` : "in a few minutes";
    return `You just sent feedback. You can send more ${when}.`;
}
