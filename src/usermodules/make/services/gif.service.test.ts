import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { UserFacingError } from "@/define";
import { settings } from "../settings";
import { toGif } from "./gif.service";

const defaults = { ...settings };
afterEach(() => void Object.assign(settings, defaults));

const solid = (width: number, height: number, alpha = 1) =>
    sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 90, alpha } } });

async function animatedWebp(): Promise<Buffer> {
    const frames = await Promise.all(
        ["red", "lime", "blue"].map((background) =>
            sharp({ create: { width: 40, height: 20, channels: 3, background } })
                .png()
                .toBuffer(),
        ),
    );
    return sharp(frames, { join: { animated: true } })
        .webp({ loop: 0, delay: [100, 100, 100] })
        .toBuffer();
}

describe("toGif", () => {
    test("converts a still image to a one-frame GIF of the same size", async () => {
        const out = await sharp(await toGif(await solid(60, 30).png().toBuffer()), { animated: true }).metadata();
        expect(out).toMatchObject({ format: "gif", width: 60, height: 30 });
        expect(out.pages ?? 1).toBe(1);
    });

    test("keeps transparency", async () => {
        const gif = await toGif(await solid(10, 10, 0).png().toBuffer());
        const pixels = await sharp(gif).ensureAlpha().raw().toBuffer();
        expect(pixels[3]).toBe(0);
    });

    test("shrinks a large image, keeping its proportions", async () => {
        const out = await sharp(await toGif(await solid(2000, 1000).png().toBuffer())).metadata();
        expect(out).toMatchObject({ width: 800, height: 400 });
    });

    test("applies the EXIF rotation of a photo", async () => {
        const photo = await solid(60, 30).jpeg().withMetadata({ orientation: 6 }).toBuffer();
        expect(await sharp(await toGif(photo)).metadata()).toMatchObject({ width: 30, height: 60 });
    });

    test("keeps every frame of an animated image", async () => {
        const out = await sharp(await toGif(await animatedWebp()), { animated: true }).metadata();
        expect(out).toMatchObject({ format: "gif", pages: 3, width: 40, pageHeight: 20 });
    });

    test("returns a GIF that fits untouched", async () => {
        const gif = await solid(10, 10).gif().toBuffer();
        expect(await toGif(gif)).toBe(gif);
    });

    test("tries smaller sizes when the GIF is too heavy, then gives up", async () => {
        const noise = randomBytes(200 * 200 * 3);
        const png = await sharp(noise, { raw: { width: 200, height: 200, channels: 3 } })
            .png()
            .toBuffer();
        settings.gifSides = [200, 50];
        settings.maxOutputBytes = 10_000;
        expect(await sharp(await toGif(png)).metadata()).toMatchObject({ width: 50 });
        settings.maxOutputBytes = 10;
        await expect(toGif(png)).rejects.toThrow("too big");
    });

    test("refuses what it can't decode or what decodes too large", async () => {
        await expect(toGif(Buffer.from("not an image"))).rejects.toBeInstanceOf(UserFacingError);
        const png = await solid(100, 100).png().toBuffer();
        settings.maxInputPixels = 50;
        await expect(toGif(png)).rejects.toBeInstanceOf(UserFacingError);
    });

    test("every frame counts as pixels", async () => {
        settings.maxInputPixels = 40 * 20 * 3;
        expect((await toGif(await animatedWebp())).length).toBeGreaterThan(0);
        settings.maxInputPixels--;
        await expect(toGif(await animatedWebp())).rejects.toThrow("too big");
    });

    test("a conversion that takes too long stops, and says so", async () => {
        const noise = randomBytes(1_600 * 1_600 * 3);
        const frame = await sharp(noise, { raw: { width: 1_600, height: 1_600, channels: 3 } })
            .png({ compressionLevel: 0 })
            .toBuffer();
        const webp = await sharp(Array(6).fill(frame), { join: { animated: true } })
            .webp({ quality: 30, effort: 0 })
            .toBuffer();
        settings.gifSides = [1_600];
        settings.encodeTimeoutMs = 1_000;
        const started = Date.now();
        await expect(toGif(webp)).rejects.toThrow("takes too long");
        expect(Date.now() - started).toBeLessThan(6_000);
    }, 20_000);
});
