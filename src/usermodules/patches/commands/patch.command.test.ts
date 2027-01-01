import { expect, test } from "bun:test";
import type { CommandContext } from "@/define";
import type { PatchDeps } from "../services/patches.service";
import patch, { runPatch } from "./patch.command";

const SERVER = "100000000000000001";
const BADGES = "apply_default_badgetracker_badges";

function setup(args: { patch?: string; data?: string }, added: string[] = ["The Zero"], on = true) {
    const patched: string[] = [];
    const replies: unknown[] = [];
    const opened: unknown[][] = [];
    const ctx = {
        args: { getString: (name: "patch" | "data") => args[name] ?? null },
        defer: async () => {},
        reply: async (p: unknown) => void replies.push(p),
        open: async (...a: unknown[]) => void opened.push(a),
    } as unknown as CommandContext;
    const deps: PatchDeps = {
        guildName: (id) => (id === SERVER ? "Target" : null),
        addBadges: async (id) => {
            patched.push(id);
            return added;
        },
        isModuleEnabled: () => on,
    };
    return { run: () => runPatch(ctx, deps), patched, opened, text: () => JSON.stringify(replies) };
}

test("only bot owners can patch", () => {
    expect(patch.botOwnerOnly).toBe(true);
});

test("alone it opens the private menu", async () => {
    const t = setup({});
    await t.run();
    expect(t.opened[0]?.[2]).toEqual({ ephemeral: true });
    expect(t.patched).toEqual([]);
});

test("with a patch and its data it applies right away", async () => {
    const t = setup({ patch: BADGES, data: SERVER });
    await t.run();
    expect(t.opened).toEqual([]);
    expect(t.patched).toEqual([SERVER]);
    expect(t.text()).toContain("Added to **Target**:");
    expect(t.text()).toContain("- The Zero");
    expect(t.text()).not.toContain("/modules");
});

test("says when there was nothing to add and when the module is off", async () => {
    const t = setup({ patch: BADGES, data: SERVER }, [], false);
    await t.run();
    expect(t.text()).toContain("Nothing to add");
    expect(t.text()).toContain("The Badge tracker is off there.");
});

test("refuses an unknown patch, missing data, a bad ID and a server the bot isn't in", async () => {
    for (const [args, message] of [
        [{ patch: "nope", data: SERVER }, "There's no patch with that name."],
        [{ patch: BADGES }, "This patch also needs: Server ID."],
        [{ patch: BADGES, data: "abc" }, "is not a Discord id"],
        [{ patch: BADGES, data: "100000000000000002" }, "I'm not in a server with that ID."],
    ] as const) {
        const t = setup(args);
        await expect(t.run()).rejects.toThrow(message);
        expect(t.patched).toEqual([]);
    }
});
