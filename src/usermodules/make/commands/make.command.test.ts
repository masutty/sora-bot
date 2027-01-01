import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Collection } from "discord.js";
import sharp from "sharp";
import type { CommandContext } from "@/define";
import { createLimiter } from "@/utils/limiter";
import make, { runMake } from "./make.command";

let png: Buffer;
let fetched: string[];
let fetchSpy: ReturnType<typeof spyOn>;

beforeEach(async () => {
    png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
        .png()
        .toBuffer();
    fetched = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
        fetched.push(url);
        return new Response(new Uint8Array(png));
    }) as unknown as typeof fetch);
});
afterEach(() => fetchSpy.mockRestore());

const file = (name: string, contentType = "image/png", size = 100) => ({ name, contentType, size, url: `https://cdn/${name}` });

function message(opts: { files?: ReturnType<typeof file>[]; embeds?: object[]; forwarded?: object; replied?: object } = {}) {
    return {
        attachments: new Collection((opts.files ?? []).map((f, i) => [String(i), f])),
        embeds: opts.embeds ?? [],
        messageSnapshots: new Collection(opts.forwarded ? [["1", opts.forwarded]] : []),
        reference: opts.replied ? { messageId: "1" } : null,
        fetchReference: async () => opts.replied,
    };
}

async function run(raw: object, ephemeral: boolean | null = null) {
    const defers: unknown[] = [];
    const replies: { files: { attachment: Buffer; name: string }[] }[] = [];
    const ctx = {
        raw,
        args: { getBoolean: () => ephemeral },
        defer: async (opts: unknown) => void defers.push(opts),
        reply: async (payload: (typeof replies)[number], opts?: unknown) => {
            expect(opts).toBeUndefined();
            replies.push(payload);
        },
    };
    await runMake(ctx as unknown as CommandContext);
    return { defers, reply: replies[0] };
}

const slash = (attachment: object) => ({ kind: "slash", interaction: { options: { getAttachment: () => attachment } } });
const prefix = (msg: object) => ({ kind: "prefix", message: msg });

describe("/make gif", () => {
    test("replies with only the GIF, public by default", async () => {
        const { defers, reply } = await run(slash(file("cat.png")));
        expect(defers).toEqual([{ ephemeral: false }]);
        expect(Object.keys(reply)).toEqual(["files"]);
        expect(reply.files[0].name).toBe("cat.gif");
        expect((await sharp(reply.files[0].attachment).metadata()).format).toBe("gif");
    });

    test("ephemeral when asked", async () => {
        expect((await run(slash(file("cat.png")), true)).defers).toEqual([{ ephemeral: true }]);
    });

    test("refuses a non-image or a huge file without downloading it", async () => {
        await expect(run(slash(file("a.txt", "text/plain")))).rejects.toThrow("isn't an image");
        await expect(run(slash(file("a.png", "image/png", 1e9)))).rejects.toThrow("too big");
        expect(fetched).toEqual([]);
    });
});

describe("the encode queue", () => {
    test("a full queue refuses before the defer, and the image isn't downloaded", async () => {
        const queue = createLimiter({ concurrent: 1, queue: 0 });
        let finish = () => {};
        const busy = queue.run(() => new Promise<void>((resolve) => (finish = resolve)));
        let deferred = false;
        const defer = async () => {
            deferred = true;
        };
        const ctx = { raw: slash(file("cat.png")), args: { getBoolean: () => null }, defer };
        await expect(runMake(ctx as unknown as CommandContext, queue)).rejects.toThrow("converting other images");
        expect([deferred, fetched]).toEqual([false, []]);
        finish();
        await busy;
    });

    test("gif has its cooldown", () => {
        expect(make.subcommandCooldowns?.gif).toEqual({ uses: 1, windowMs: 20_000, scope: "user" });
    });
});

describe("!make gif", () => {
    test("uses the replied message's image", async () => {
        const { reply } = await run(prefix(message({ replied: message({ files: [file("notes.txt", "text/plain"), file("dog.jpg")] }) })));
        expect(reply.files[0].name).toBe("dog.gif");
    });

    test("prefers an image attached to the call", async () => {
        await run(prefix(message({ files: [file("own.png")], replied: message({ files: [file("other.png")] }) })));
        expect(fetched).toEqual(["https://cdn/own.png"]);
    });

    test("reads a forwarded message", async () => {
        await run(prefix(message({ replied: message({ forwarded: message({ files: [file("fwd.png")] }) }) })));
        expect(fetched).toEqual(["https://cdn/fwd.png"]);
    });

    test("reads an embed through Discord's proxy only", async () => {
        const embed = { image: null, thumbnail: { url: "http://10.0.0.1/x.png", proxyURL: "https://proxy/x.png" } };
        await run(prefix(message({ replied: message({ embeds: [embed] }) })));
        expect(fetched).toEqual(["https://proxy/x.png"]);
        const unproxied = { image: { url: "http://10.0.0.1/x.png" }, thumbnail: null };
        await expect(run(prefix(message({ replied: message({ embeds: [unproxied] }) })))).rejects.toThrow("Reply to an image");
    });

    test("is never ephemeral, so the favorited GIF isn't deleted", async () => {
        expect((await run(prefix(message({ files: [file("a.png")] })), true)).defers).toEqual([{ ephemeral: false }]);
    });

    test("says what to do without an image", async () => {
        await expect(run(prefix(message()))).rejects.toThrow("Reply to an image or attach one.");
    });
});
