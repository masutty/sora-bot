import { expect, test } from "bun:test";
import { settings } from "../settings";
import { downloadImages } from "./images";

const bytes = (...head: number[]) => new Uint8Array([...head, 0, 0]);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const text = (value: string) => new TextEncoder().encode(value);
const file = (over = {}) => ({ url: "https://cdn.test/x", size: 1000, ...over });
const get = (body: Uint8Array<ArrayBuffer> = PNG, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test("the content decides what is an image, and the names are ours", async () => {
    const cases: [Uint8Array<ArrayBuffer>, string[]][] = [
        [PNG, ["screenshot1.png"]],
        [bytes(0xff, 0xd8, 0xff), ["screenshot1.jpg"]],
        [text("GIF89a.."), ["screenshot1.gif"]],
        [text("RIFF1234WEBP"), ["screenshot1.webp"]],
        [text("RIFF1234WAVE"), []],
        [text("<html>"), []],
        [text(""), []],
    ];
    for (const [body, names] of cases) expect((await downloadImages([file()], get(body))).map((f) => f.name)).toEqual(names);
});

test("too many, too big, or bigger than declared are left out", async () => {
    expect(
        await downloadImages(
            Array.from({ length: 9 }, () => file()),
            get(),
        ),
    ).toHaveLength(settings.maxImages);
    expect(await downloadImages([file({ size: settings.maxImageBytes + 1 })], get())).toEqual([]);
    expect(await downloadImages([file({ size: settings.maxImageBytes }), file()], get())).toHaveLength(1);
    expect(await downloadImages([file({ size: 2 })], get())).toEqual([]);
});

test("a failed download is left out instead of failing the feedback", async () => {
    expect(await downloadImages([file()], get(PNG, 404))).toEqual([]);
    const broken = (async () => Promise.reject(new Error("net"))) as unknown as typeof fetch;
    expect(await downloadImages([file()], broken)).toEqual([]);
});
