import { afterAll, expect, test } from "bun:test";
import { DownloadTooBigError, downloadBytes } from "./download";

const server = Bun.serve({
    port: 0,
    fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/missing") return new Response("no", { status: 404 });
        if (path === "/slow") return new Promise(() => {});
        // Streamed, so no Content-Length tells the size.
        const body = new ReadableStream({
            start(c) {
                for (let i = 0; i < 4; i++) c.enqueue(new Uint8Array(10).fill(i));
                c.close();
            },
        });
        return new Response(body);
    },
});
afterAll(() => server.stop(true));
const at = (path: string) => `http://localhost:${server.port}${path}`;

test("returns the bytes of a file within the limits", async () => {
    const data = await downloadBytes(at("/file"), { maxBytes: 40, timeoutMs: 1_000 });
    expect(data).toHaveLength(40);
    expect(data[39]).toBe(3);
});

test("stops at the size limit even when no size was announced", async () => {
    await expect(downloadBytes(at("/file"), { maxBytes: 39, timeoutMs: 1_000 })).rejects.toBeInstanceOf(DownloadTooBigError);
});

test("gives up on a server that never answers, and on an HTTP error", async () => {
    await expect(downloadBytes(at("/slow"), { maxBytes: 40, timeoutMs: 30 })).rejects.toThrow();
    await expect(downloadBytes(at("/missing"), { maxBytes: 40, timeoutMs: 1_000 })).rejects.toThrow("HTTP 404");
});
