import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { type LeftMemberDeps, type LeftMemberSnapshot, leftMemberView } from "./left-member.view";

const OWNER = "owner";

const json = (payload: ViewPayload) => JSON.stringify(payload.components);

function fakeDeps(world: { snap: LeftMemberSnapshot; admin?: boolean }) {
    const calls: string[] = [];
    const deps: LeftMemberDeps = {
        load: async () => ({ ...world.snap }),
        unlink: async () => void calls.push("unlink"),
        resetPreview: async () => ({ sessions: 1, finds: 2, badges: 0, seeds: 5, xp: 6 }),
        reset: async () => {
            calls.push("reset");
            return { sessions: 1, finds: 2, badges: 0, seeds: 5, xp: 6 };
        },
        deleteEverything: async () => {
            calls.push("delete");
            world.snap = { profile: false, leftAt: null, channelId: null };
        },
    };
    return { deps, calls };
}

const snap: LeftMemberSnapshot = { profile: true, leftAt: new Date("2026-12-01T00:00:00Z"), channelId: "c1" };

async function open(world: { snap: LeftMemberSnapshot; admin?: boolean }, limited = false) {
    const fake = createFakeViewTransport();
    const { deps, calls } = fakeDeps(world);
    const allowed = () => (world.admin === false ? "No longer." : true);
    void fake.run({ ...leftMemberView("gone_user", deps, { limited }), allowed }, undefined, OWNER);
    await fake.flush();
    /** Clicks `key`, answering its form with `confirm`; `during` runs while the form is open. */
    const submit = async (key: string, confirm: string, during?: () => void) => {
        const ack = fake.modalSubmit(OWNER);
        fake.modalResult = async () => {
            during?.();
            return { values: { confirm }, ack };
        };
        await fake.emit(fake.click(key, OWNER));
    };
    return { fake, calls, submit, screen: () => json(fake.lastPayload()) };
}

test("shows who left, when, and their macro channel", async () => {
    const { screen } = await open({ snap });
    expect(screen()).toContain("## `gone_user`");
    expect(screen()).toContain("Left the server <t:1796083200:R>");
    expect(screen()).toContain("Macro channel: <#c1>");
    for (const label of ["Unlink, delete channel", "Reset", "Delete"]) expect(screen()).toContain(`"label":"${label}"`);
});

test("leaves out an unknown leave time and a missing channel", async () => {
    const { screen } = await open({ snap: { profile: true, leftAt: null, channelId: null } });
    expect(screen()).toContain("Left the server");
    expect(screen()).not.toContain("<t:");
    expect(screen()).not.toContain("Macro channel");
});

test("a moderator gets only Close", async () => {
    const { screen } = await open({ snap }, true);
    expect([...screen().matchAll(/"label":"([^"]+)"/g)].map((m) => m[1])).toEqual(["Close"]);
    expect(Object.keys(leftMemberView("gone_user", fakeDeps({ snap }).deps, { limited: true }).on ?? {})).toEqual(["close"]);
});

test("the confirm name changes nothing when wrong, and deletes when right", async () => {
    const { calls, submit, screen } = await open({ snap: { ...snap } });
    await submit("deleteAll", "nope");
    expect(calls).toEqual([]);
    await submit("deleteAll", "gone_user");
    expect(calls).toEqual(["delete"]);
    expect(screen()).toContain("No data left in this server.");
});

test("someone who stopped being an administrator changes nothing, also with the form open", async () => {
    const world = { snap, admin: true };
    const { fake, calls, submit } = await open(world);
    await submit("reset", "gone_user", () => {
        world.admin = false;
    });
    await fake.emit(fake.click("unlink", OWNER));
    expect(calls).toEqual([]);
    expect(fake.notifies.map((n) => n.content)).toEqual(["No longer.", "No longer."]);
});
