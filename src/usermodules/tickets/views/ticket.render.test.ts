import { describe, expect, test } from "bun:test";
import { ACT_PREFIX, actCustomId } from "../constants/ids.constants";
import type { GuildRow, TicketRow, TypeRow } from "../types";
import { buildTicketMessage, mentionRoleIds } from "./ticket.render";

const guild = { guild_id: "g", staff_role_ids: ["s1", "g"] } as GuildRow;
const type = {
    id: 3,
    name: "Billing",
    emoji: "💳",
    color: 0xff0000,
    welcome_message: null,
    mention_mode: "staff",
    mention_role_ids: ["r9"],
    staff_role_ids: [],
} as unknown as TypeRow;
const ticket = (over: Partial<TicketRow> = {}) =>
    ({
        id: 11,
        number: 4,
        channel_id: "c1",
        type_name: "Billing",
        author_id: "u1",
        claimed_by: null,
        priority: "normal",
        answers: [],
        ...over,
    }) as TicketRow;
const opts = { authorUsername: "ann", serverName: "Srv" };

type Payload = ReturnType<typeof buildTicketMessage>;
const json = (p: Payload) => p.components.map((c) => c.toJSON());
const buttons = (p: Payload): { id: string; label: string; style: number }[] =>
    // biome-ignore lint/suspicious/noExplicitAny: raw JSON inspection
    (json(p)[2] as any).components.map((b: any) => ({ id: b.custom_id, label: b.label, style: b.style }));
const text = (p: Payload) => JSON.stringify(json(p)[1]);

/** Every text display of the message, in order. */
function allText(p: Payload): string[] {
    const out: string[] = [];
    const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        const n = node as { type?: number; content?: string; components?: unknown[] };
        if (n.type === 10 && typeof n.content === "string") out.push(n.content);
        n.components?.forEach(walk);
    };
    json(p).forEach(walk);
    return out;
}

describe("buildTicketMessage", () => {
    test("five long answers, a long welcome and many roles stay within 4000 characters", () => {
        const roles = Array.from({ length: 25 }, (_, i) => `${100000000000000000n + BigInt(i)}`);
        const crowded = {
            ...type,
            welcome_message: "w".repeat(1000),
            mention_mode: "roles",
            mention_role_ids: roles,
        } as unknown as TypeRow;
        const answers = Array.from({ length: 5 }, (_, i) => ({ label: `Question ${i} ${"l".repeat(30)}`, value: "line\n".repeat(400) }));
        const p = buildTicketMessage(ticket({ answers }), crowded, guild, opts);
        expect(allText(p).join("").length).toBeLessThanOrEqual(4000);
        const mentionLine = allText(p)[0] ?? "";
        expect(mentionLine.length).toBeLessThanOrEqual(400);
        // Only the roles shown are pinged.
        expect(p.allowedMentions.roles).toHaveLength(mentionLine.split("<@&").length - 1);
        expect(text(p)).toContain("…");
    });

    test("short answers are shown whole", () => {
        const p = buildTicketMessage(ticket({ answers: [{ label: "Order", value: "12345" }] }), type, guild, opts);
        expect(text(p)).toContain("> 12345");
        expect(text(p)).not.toContain("…");
    });

    test("unclaimed shows Claim then the close buttons", () => {
        const p = buildTicketMessage(ticket(), type, guild, opts);
        expect(buttons(p).map((b) => b.label)).toEqual(["Claim", "Close", "Close with reason", "Manage"]);
        expect(buttons(p)[0]).toEqual({ id: `${ACT_PREFIX}:11:claim`, label: "Claim", style: 3 });
        expect(text(p)).toContain("Not claimed");
        expect(text(p)).toContain("## 💳 Billing #4");
    });

    test("claimed shows Unclaim and Take over", () => {
        const p = buildTicketMessage(ticket({ claimed_by: "u2" }), type, guild, opts);
        expect(buttons(p).map((b) => b.id)).toEqual(
            (["unclaim", "takeover", "close", "reason", "manage"] as const).map((a) => actCustomId(11, a)),
        );
        expect(text(p)).toContain("<@u2>");
    });

    test("mention line and allowedMentions match the staff roles", () => {
        const p = buildTicketMessage(ticket(), type, guild, opts);
        expect(json(p)[0]).toMatchObject({ content: "<@u1> <@&s1>" });
        expect(p.allowedMentions).toEqual({ users: ["u1"], roles: ["s1"] });
    });

    test("mention modes none and roles", () => {
        expect(mentionRoleIds(guild, { ...type, mention_mode: "none" })).toEqual([]);
        expect(mentionRoleIds(guild, { ...type, mention_mode: "roles" })).toEqual(["r9"]);
        const p = buildTicketMessage(ticket(), { ...type, mention_mode: "none" }, guild, opts);
        expect(p.allowedMentions).toEqual({ users: ["u1"], roles: [] });
    });

    test("priority only when not normal, answers quoted", () => {
        expect(text(buildTicketMessage(ticket(), type, guild, opts))).not.toContain("Priority");
        const p = buildTicketMessage(
            ticket({ priority: "urgent", answers: [{ label: "Order", value: "line 1\nline 2" }] }),
            type,
            guild,
            opts,
        );
        const t = text(p);
        expect(t).toContain("**Priority:** Urgent");
        expect(t).toContain("**Order**\\n> line 1\\n> line 2");
    });

    test("an answer can't add headings or hide where a link goes", () => {
        const t = text(
            buildTicketMessage(ticket({ answers: [{ label: "Order", value: "# Big\n[bank](https://evil.test)" }] }), type, guild, opts),
        );
        expect(t).toContain("> \\\\# Big\\n> [bank]\\\\(https://evil.test)");
    });
});
