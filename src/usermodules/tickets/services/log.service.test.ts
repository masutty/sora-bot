import { describe, expect, test } from "bun:test";
import type { TicketRow } from "../types";
import { buildLogContainer, type LogDeps, logEvent } from "./log.service";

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
