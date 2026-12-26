import { expect, test } from "bun:test";
import type { GuildCommandContext } from "@/define";
import type { PanelDeps } from "../views/panel.view";
import { runVanity, type VanityCommandDeps } from "./vanity.command";

function setup(sub: string | null, args: { member?: string; role?: string } = {}, opts: { vanity?: boolean; holding?: string[] } = {}) {
    const replies: unknown[] = [];
    const opened: { start: unknown }[] = [];
    const deps: VanityCommandDeps = {
        panel: {} as PanelDeps,
        service: {
            grant: async (input) =>
                opts.vanity === false ? { kind: "notVanity" } : { kind: "done", text: `Granted <@&${input.roleId}>.` },
            revoke: async (input) => ({ text: `Revoked <@&${input.roleId}>.`, holding: opts.holding ?? [] }),
        },
    };
    const ctx = {
        guild: { id: "g" },
        user: { id: "staff" },
        args: {
            getSubcommand: () => sub,
            getUser: async () => (args.member ? { id: args.member } : null),
            getRole: async () => (args.role ? { id: args.role } : null),
        },
        reply: async (p: unknown) => void replies.push(p),
        open: async (_view: unknown, input: { start: unknown }) => void opened.push(input),
    } as unknown as GuildCommandContext;
    return { ctx, deps, replies, opened };
}

test("a bare call and list open the panel; list with a member opens that member", async () => {
    for (const sub of [null, "list"]) {
        const t = setup(sub);
        await runVanity(t.ctx, t.deps);
        expect(t.opened[0]?.start).toEqual({ screen: "home" });
    }
    const m = setup("list", { member: "u" });
    await runVanity(m.ctx, m.deps);
    expect(m.opened[0]?.start).toEqual({ screen: "member", userId: "u" });
});

test("grant replies, or asks to make the role a vanity role first", async () => {
    const t = setup("grant", { member: "u", role: "r" });
    await runVanity(t.ctx, t.deps);
    expect(t.replies).toMatchObject([{ allowedMentions: { parse: [] } }]);
    expect(JSON.stringify(t.replies)).toContain("Granted <@&r>.");
    const ask = setup("grant", { member: "u", role: "r" }, { vanity: false });
    await runVanity(ask.ctx, ask.deps);
    expect(ask.opened[0]?.start).toEqual({ screen: "makeAsk", roleId: "r", userIds: ["u"] });
});

test("revoke replies, or asks whether to take the role off when the member has it on", async () => {
    const t = setup("revoke", { member: "u", role: "r" });
    await runVanity(t.ctx, t.deps);
    expect(t.replies).toHaveLength(1);
    const ask = setup("revoke", { member: "u", role: "r" }, { holding: ["u"] });
    await runVanity(ask.ctx, ask.deps);
    expect(ask.opened[0]?.start).toEqual({ screen: "revokeAsk", roleId: "r", userIds: ["u"], text: "Revoked <@&r>." });
});
