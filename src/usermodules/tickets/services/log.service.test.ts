import { describe, expect, test } from "bun:test";
import type { TicketRow } from "../types";
import { buildLogContainer, claimChain, formatDuration, type LogDeps, logEvent } from "./log.service";

const ticket = { number: 7, channel_id: "c1", status: "open", type_name: "Billing", author_id: "u1" } as TicketRow;
const guild = (over: object = {}) => ({ guild_id: "g", log_channel_id: "log", log_events: ["open"] as never, ...over });

function fakes(canPost = true) {
    const sent: string[] = [];
    const warns: string[] = [];
    const deps: LogDeps = {
        canPost: async () => canPost,
        send: async (channelId) => void sent.push(channelId),
        warn: (m) => void warns.push(m),
    };
    return { deps, sent, warns };
}

describe("logEvent", () => {
    test("posts an enabled event", async () => {
        const f = fakes();
        await logEvent(f.deps, guild(), { kind: "open", ticket });
        expect(f.sent).toEqual(["log"]);
    });

    test("skips a disabled event, an unset channel and an unpostable channel", async () => {
        const f = fakes();
        await logEvent(f.deps, guild({ log_events: [] }), { kind: "open", ticket });
        await logEvent(f.deps, guild({ log_channel_id: null }), { kind: "open", ticket });
        expect(f.sent).toEqual([]);
        const blocked = fakes(false);
        await logEvent(blocked.deps, guild(), { kind: "open", ticket });
        expect(blocked.sent).toEqual([]);
        expect(blocked.warns).toHaveLength(1);
    });

    test("never throws when sending fails", async () => {
        const f = fakes();
        f.deps.send = async () => {
            throw new Error("boom");
        };
        await logEvent(f.deps, guild(), { kind: "open", ticket });
        expect(f.warns[0]).toContain("boom");
    });

    test("open container lists ticket, type, author and warnings", () => {
        const json = JSON.stringify(buildLogContainer({ kind: "open", ticket, warnings: ["careful"] }).toJSON());
        expect(json).toContain("#7 <#c1>");
        expect(json).toContain("Billing");
        expect(json).toContain("<@u1>");
        expect(json).toContain("careful");
    });
});

describe("close log", () => {
    const closed = { ...ticket, status: "closed" } as TicketRow;
    const base = { kind: "close" as const, ticket: closed, closedBy: "u2", reason: null, claimChain: [], durationMs: 3_725_000 };

    test("lists the claim chain, closer, duration, reason and the transcript file", () => {
        const json = JSON.stringify(
            buildLogContainer({ ...base, reason: "line one\nline two", claimChain: ["a", "b"], transcript: "ticket-7.html" }).toJSON(),
        );
        expect(json).toContain("<@a> → <@b>");
        expect(json).toContain("<@u2>");
        expect(json).toContain("1h 2m");
        expect(json).toContain("**Reason:** line one\\n> line two");
        expect(json).toContain("attachment://ticket-7.html");
        expect(json).not.toContain("<#c1>");
    });

    test("a typed reason can't add headings, quotes or hidden links", () => {
        const reason = "ok\n# Big\n> quoted\n[bank](https://evil.test)";
        const json = JSON.stringify(buildLogContainer({ ...base, reason }).toJSON());
        expect(JSON.parse(json).components[0].content).toContain("> \\# Big\n> \\> quoted\n> [bank]\\(https://evil.test)");
    });

    test("every re-uploaded attachment is a File component of the container", () => {
        const container = buildLogContainer({
            ...base,
            transcript: "ticket-7.html",
            attachments: ["1-a.png", "2-b.txt"],
        }).toJSON();
        const files = JSON.stringify(container).match(/attachment:\/\/[^"]+/g);
        expect(files).toEqual(["attachment://ticket-7.html", "attachment://1-a.png", "attachment://2-b.txt"]);
    });

    test("a failed post is retried once with the transcript alone", async () => {
        const f = fakes();
        const posts: { files: string[]; json: string }[] = [];
        f.deps.send = async (_c, payload) => {
            posts.push({ files: (payload.files ?? []).map((x) => x.name), json: JSON.stringify(payload.components[0]?.toJSON()) });
            if (posts.length === 1) throw new Error("too big");
        };
        const html = { name: "ticket-7.html", data: new Uint8Array(1) };
        const photo = { name: "1-a.png", data: new Uint8Array(1) };
        const plain = { name: "ticket-7.html", data: new Uint8Array(2) };
        const posted = await logEvent(f.deps, guild({ log_events: ["close"] }), {
            ...base,
            transcript: "ticket-7.html",
            files: [html, photo],
            attachments: ["1-a.png"],
            fallback: plain,
        });
        expect(posted).toBe(true);
        expect(posts.map((p) => p.files)).toEqual([["ticket-7.html", "1-a.png"], ["ticket-7.html"]]);
        expect(posts[0]?.json).toContain("attachment://1-a.png");
        expect(posts[1]?.json).not.toContain("attachment://1-a.png");
        expect(f.warns).toHaveLength(1);
    });

    test("without a fallback a failed close log is not retried", async () => {
        const f = fakes();
        let tries = 0;
        f.deps.send = async () => {
            tries++;
            throw new Error("boom");
        };
        const event = { ...base, files: [{ name: "ticket-7.html", data: new Uint8Array(1) }] };
        expect(await logEvent(f.deps, guild({ log_events: ["close"] }), event)).toBe(false);
        expect(tries).toBe(1);
        expect(await logEvent(f.deps, guild({ log_events: [] }), event)).toBe(true);
    });

    test("says Not claimed, notes a failed DM and posts the files", async () => {
        const json = JSON.stringify(buildLogContainer({ ...base, dmFailed: true }).toJSON());
        expect(json).toContain("Not claimed");
        expect(json).toContain("-# I couldn't DM the author.");
        const sent: unknown[] = [];
        const f = fakes();
        f.deps.send = async (_c, payload) => void sent.push(payload.files);
        const files = [{ name: "ticket-7.html", data: new Uint8Array(1) }];
        await logEvent(f.deps, guild({ log_events: ["close"] }), { ...base, files });
        expect(sent).toEqual([files]);
    });

    test("claimChain follows claims and takeovers and merges repeats; formatDuration shows two units", () => {
        const events = [
            { kind: "claim", actor_id: "a" },
            { kind: "unclaim", actor_id: "a" },
            { kind: "claim", actor_id: "a" },
            { kind: "takeover", actor_id: "b" },
        ] as const;
        expect(claimChain(events)).toEqual(["a", "b"]);
        expect(claimChain([])).toEqual([]);
        expect([0, 12_000, 250_000, 3_725_000, 190_000_000].map(formatDuration)).toEqual(["0s", "12s", "4m 10s", "1h 2m", "2d 4h"]);
    });
});
