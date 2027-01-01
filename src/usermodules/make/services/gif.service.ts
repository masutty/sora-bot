import sharp from "sharp";
import { UserFacingError } from "@/define";
import { settings } from "../settings";

const TOO_BIG = "That image is too big to turn into a GIF.";
const TOO_SLOW = "That image takes too long to turn into a GIF. Try a smaller one.";
const UNREADABLE = "I can't read that image. Try a PNG, JPEG or WebP.";

/** sharp says why only in the message. */
function refusal(err: unknown): UserFacingError {
    const message = err instanceof Error ? err.message : "";
    return new UserFacingError(/^timeout/i.test(message) ? TOO_SLOW : /pixel limit/i.test(message) ? TOO_BIG : UNREADABLE);
}

/** Converts an image to a real GIF. An animated input stays animated; a GIF that already fits is returned as is. */
export async function toGif(input: Buffer): Promise<Buffer> {
    const options = { animated: true, limitInputPixels: settings.maxInputPixels };
    const metadata = await sharp(input, options)
        .metadata()
        .catch((err) => {
            throw refusal(err);
        });
    if (metadata.format === "gif" && input.length <= settings.maxOutputBytes) return input;

    const deadline = Date.now() + settings.encodeTimeoutMs;
    const animated = (metadata.pages ?? 1) > 1;
    for (const side of settings.gifSides) {
        // Whole seconds only, and 0 would mean no limit.
        const seconds = Math.ceil((deadline - Date.now()) / 1000);
        if (seconds <= 0) throw new UserFacingError(TOO_SLOW);
        const image = sharp(input, options).timeout({ seconds });
        // EXIF rotation only exists on still photos, and sharp refuses to rotate several frames.
        if (!animated) image.autoOrient();
        const gif = await image
            .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
            .gif()
            .toBuffer()
            .catch((err) => {
                throw refusal(err);
            });
        if (gif.length <= settings.maxOutputBytes) return gif;
    }
    throw new UserFacingError(TOO_BIG);
}
