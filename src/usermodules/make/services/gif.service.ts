import sharp from "sharp";
import { UserFacingError } from "@/define";
import { settings } from "../settings";

const UNREADABLE = "I can't read that image. Try a PNG, JPEG or WebP.";

/** Converts an image to a real GIF. An animated input stays animated; a GIF that already fits is returned as is. */
export async function toGif(input: Buffer): Promise<Buffer> {
    const options = { animated: true, limitInputPixels: settings.maxInputPixels };
    const metadata = await sharp(input, options)
        .metadata()
        .catch(() => {
            throw new UserFacingError(UNREADABLE);
        });
    if (metadata.format === "gif" && input.length <= settings.maxOutputBytes) return input;

    const animated = (metadata.pages ?? 1) > 1;
    for (const side of settings.gifSides) {
        const image = sharp(input, options);
        // EXIF rotation only exists on still photos, and sharp refuses to rotate several frames.
        if (!animated) image.autoOrient();
        const gif = await image
            .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
            .gif()
            .toBuffer()
            .catch(() => {
                throw new UserFacingError(UNREADABLE);
            });
        if (gif.length <= settings.maxOutputBytes) return gif;
    }
    throw new UserFacingError("That image is too big to turn into a GIF.");
}
