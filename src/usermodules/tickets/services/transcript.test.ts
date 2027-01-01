import { describe, expect, test } from "bun:test";
import { buildTranscriptHtml, escapeHtml, extractComponentText, planAttachments, safeFileName, type TranscriptMessage } from "./transcript";

const ticket = {
    number: 4,
    type_name: "<b>Billing</b>",
    author_id: "u1",
    opened_at: new Date("2026-01-01T10:00:00Z"),
    closed_at: new Date("2026-01-01T11:00:00Z"),
};

const message = (over: Partial<TranscriptMessage> = {}): TranscriptMessage => ({
    id: "m1",
    authorId: "u1",
    authorName: "Ann",
    avatarUrl: "https://cdn.test/a.png",
    createdAt: new Date("2026-01-01T10:05:09Z"),
    content: "hello",
    attachments: [],
    embeds: [],
    ...over,
});

describe("buildTranscriptHtml", () => {
    const page = (over: object) => buildTranscriptHtml({ ticket, serverName: "s", authorName: "a", saved: [], messages: [], ...over });
    const CUT = /This ticket was too long to save whole\. Only its newest messages are here: ([\d,]+)\./;

    test("past the byte limit the oldest messages are left out, and the page says how many it kept", () => {
        const messages = Array.from({ length: 50 }, (_, i) => message({ id: `${i}`, content: `<${i}>${"&".repeat(200)}` }));
        const html = page({ messages, maxBytes: 20_000 });
        const kept = Number(CUT.exec(html)?.[1]);
        expect(kept).toBeGreaterThan(5);
        expect(kept).toBeLessThan(50);
        expect(Buffer.byteLength(html)).toBeLessThan(23_000);
        expect(html.match(/class="msg"/g)).toHaveLength(kept);
        expect(html).toContain("&lt;49&gt;");
        expect(html).not.toContain("&lt;0&gt;");
    });

    test("a ticket cut while it was read says so, a whole one doesn't", () => {
        expect(CUT.exec(page({ messages: [message()], cut: true }))?.[1]).toBe("1");
        expect(page({ messages: [message()], maxBytes: 10_000 })).not.toMatch(CUT);
    });

    test("escapes every user text and keeps the markup safe", () => {
        const html = buildTranscriptHtml({
            ticket,
            serverName: "<script>alert(1)</script>",
            authorName: '"><img src=x onerror=1>',
            saved: [],
            messages: [
                message({
                    authorName: "<i>Eve</i>",
                    content: "<script>steal()</script>\nline two & more",
                    embeds: [{ title: "<u>t</u>", description: "<d>" }],
                    attachments: [{ id: "a1", name: "<x>.png", url: "javascript:alert(1)", size: 1 }],
                    avatarUrl: "javascript:alert(2)",
                }),
            ],
        });
        expect(html).not.toContain("<script");
        expect(html).not.toContain("<img src=x");
        expect(html).not.toContain("javascript:");
        expect(html).toContain("&lt;script&gt;steal()&lt;/script&gt;<br>line two &amp; more");
        expect(html).toContain("&lt;b&gt;Billing&lt;/b&gt;");
        expect(html).toContain("&lt;x&gt;.png (not saved)");
        expect(html).toContain("Ticket #4");
        expect(html).toContain("2026-01-01 10:05:09 UTC");
    });

    test("a saved attachment says it is in the log message; the others link their original URL", () => {
        const html = buildTranscriptHtml({
            ticket,
            serverName: "S",
            authorName: "Ann",
            saved: [{ id: "a1", fileName: "1-pic.png" }],
            messages: [
                message({
                    attachments: [
                        { id: "a1", name: "pic.png", url: "https://cdn.test/pic.png", size: 1 },
                        { id: "a2", name: "doc.pdf", url: "https://cdn.test/doc.pdf?x=1&y=2", size: 1 },
                    ],
                }),
            ],
        });
        expect(html).toContain("pic.png (saved in the log message as 1-pic.png)");
        expect(html).not.toContain("attachment://");
        expect(html).toContain('<a href="https://cdn.test/doc.pdf?x=1&amp;y=2">doc.pdf</a> (not saved)');
    });

    test("a page for a DM links every original URL without a not-saved note", () => {
        const html = buildTranscriptHtml({
            ticket,
            serverName: "S",
            authorName: "Ann",
            saved: [],
            linkOriginals: true,
            messages: [message({ attachments: [{ id: "a2", name: "doc.pdf", url: "https://cdn.test/doc.pdf", size: 1 }] })],
        });
        expect(html).toContain('<a href="https://cdn.test/doc.pdf">doc.pdf</a></div>');
        expect(html).not.toContain("not saved");
    });
});

describe("planAttachments", () => {
    const file = (id: string, size: number) => ({ id, name: id, url: `https://x/${id}`, size });
    const msgs = [message({ attachments: [file("a", 5), file("b", 4), file("c", 2), file("d", 1)] })];

    test("skips what would pass the byte budget and keeps trying smaller ones", () => {
        expect(planAttachments(msgs, { maxBytes: 8, maxFiles: 10 }).map((a) => a.id)).toEqual(["a", "c", "d"]);
    });

    test("stops at the file limit", () => {
        expect(planAttachments(msgs, { maxBytes: 100, maxFiles: 2 }).map((a) => a.id)).toEqual(["a", "b"]);
    });
});

test("escapeHtml and safeFileName", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(safeFileName("my file (1).PNG")).toBe("my_file_1_.PNG");
    expect(safeFileName("../..")).toBe("_..");
    expect(safeFileName("")).toBe("file");
});

test("extractComponentText reads text displays, nested and in section accessories", () => {
    const text = extractComponentText([
        { type: 10, content: "mention" },
        {
            type: 17,
            components: [
                { type: 10, content: "## Billing #4" },
                { type: 9, components: [{ type: 10, content: "body" }] },
            ],
        },
        { type: 1, components: [{ type: 2, label: "Claim" }] },
    ]);
    expect(text).toBe("mention\n## Billing #4\nbody");
});
