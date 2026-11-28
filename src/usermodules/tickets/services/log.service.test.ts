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
