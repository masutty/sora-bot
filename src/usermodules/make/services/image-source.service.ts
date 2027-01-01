import type { Attachment, Message } from "discord.js";
import { UserFacingError } from "@/define";
import { DownloadTooBigError, downloadBytes } from "@/utils/download";
import { settings } from "../settings";

export interface ImageSource {
    url: string;
    /** File name without the extension. */
    name: string;
}

type ImageAttachment = Pick<Attachment, "url" | "name" | "contentType" | "size">;
type ImageMessage = Pick<Message, "attachments" | "embeds" | "messageSnapshots">;

const TOO_BIG = "That image is too big.";
const isImage = (attachment: ImageAttachment) => attachment.contentType?.startsWith("image/") ?? false;

export function fromAttachment(attachment: ImageAttachment): ImageSource {
    if (!isImage(attachment)) throw new UserFacingError("That file isn't an image.");
    if (attachment.size > settings.maxInputBytes) throw new UserFacingError(TOO_BIG);
    return { url: attachment.url, name: attachment.name.replace(/\.[^.]*$/, "") || "image" };
}

function findIn(message: ImageMessage): ImageSource | null {
    for (const { attachments } of [message, ...message.messageSnapshots.values()]) {
        const attachment = attachments?.find(isImage);
        if (attachment) return fromAttachment(attachment);
    }
    for (const { embeds } of [message, ...message.messageSnapshots.values()]) {
        for (const embed of embeds ?? []) {
            // Only Discord's proxy: the original URL is any host the sender chose.
            const url = embed.image?.proxyURL ?? embed.thumbnail?.proxyURL;
            if (url) return { url, name: "image" };
        }
    }
    return null;
}

/** The image a prefix call points at: attached to the call itself, else in the replied message. */
export async function fromMessage(message: ImageMessage & Pick<Message, "reference" | "fetchReference">): Promise<ImageSource> {
    const own = findIn(message);
    if (own) return own;
    const replied = message.reference?.messageId ? await message.fetchReference().catch(() => null) : null;
    const found = replied && findIn(replied);
    if (!found) throw new UserFacingError("Reply to an image or attach one.");
    return found;
}

export async function download(source: ImageSource): Promise<Buffer> {
    try {
        return Buffer.from(await downloadBytes(source.url, { maxBytes: settings.maxInputBytes, timeoutMs: settings.downloadTimeoutMs }));
    } catch (err) {
        throw new UserFacingError(err instanceof DownloadTooBigError ? TOO_BIG : "I couldn't download that image.");
    }
}
