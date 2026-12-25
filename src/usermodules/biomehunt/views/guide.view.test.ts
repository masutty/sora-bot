import { expect, test } from "bun:test";
import { createFakeViewTransport, defineView, type ViewPayload } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { closeAs, GUIDE_MENUS, type GuideDeps, guideView, MODERATOR_MENUS, PROBLEMS, withBack } from "./guide.view";

const OWNER = "owner";
type Json = { type?: number; custom_id?: string; label?: string; content?: string; disabled?: boolean };

function flatten(payload: ViewPayload): Json[] {
    const out: Json[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) {
            for (const child of json) walk(child);
            return;
        }
        const obj = json as Json & { components?: unknown; accessory?: unknown };
        out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}
const text = (p: ViewPayload) =>
    flatten(p)
        .map((c) => c.content ?? "")
        .join("\n");
const keys = (p: ViewPayload) => flatten(p).flatMap((c) => (c.custom_id ? [c.custom_id.split(":").slice(2).join(":")] : []));

async function open(over: Partial<GuideDeps> = {}, level: "admin" | "mod" = "admin") {
    const calls: unknown[][] = [];
    const deps: GuideDeps = {
        openMenu: async (menu) => void calls.push([menu]),
        openMember: async (id) => void calls.push(["member", id]),
        ...over,
    };
    const fake = createFakeViewTransport();
    void fake.run(guideView(deps), { level }, OWNER);
    await fake.flush();
    return { fake, calls, click: (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values)) };
}

test("opens on Getting started; tabs switch and stay enabled; screens fit 40 components", async () => {
    const { fake, click } = await open();
    expect(text(fake.lastPayload())).toContain("## Getting started");
    for (const [tab, title] of [
        ["mod", "Moderators"],
        ["fix", "Troubleshooting"],
    ]) {
        await click(`tab:${tab}`);
        expect(text(fake.lastPayload())).toContain(`## ${title}`);
        expect(flatten(fake.lastPayload()).some((c) => c.disabled)).toBe(false);
        expect(flatten(fake.lastPayload()).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
    }
});

test("every menu has a button somewhere, and it opens that menu", async () => {
    const { fake, calls, click } = await open();
    const seen = new Set<string>();
    for (const [tab, problem] of [["start"], ["mod"], ...PROBLEMS.map((_, i) => ["fix", String(i)])]) {
        await click(`tab:${tab}`);
        if (problem) await click("problem", [problem]);
        for (const key of keys(fake.lastPayload()).filter((k) => k.startsWith("menu:"))) {
            await click(key);
            expect(calls.at(-1)).toEqual([key.slice("menu:".length)]);
            seen.add(key.slice("menu:".length));
        }
    }
    expect([...seen].sort()).toEqual([...GUIDE_MENUS].sort());
});

const firstLine = (p: (typeof PROBLEMS)[number]) => ("steps" in p ? p.steps : p.checks)[0];

test("troubleshooting shows only the picked problem", async () => {
    const { fake, click } = await open();
    await click("tab:fix");
    expect(text(fake.lastPayload())).not.toContain("Check these");
    for (const [i, problem] of PROBLEMS.entries()) {
        await click("problem", [String(i)]);
        expect(text(fake.lastPayload())).toContain(firstLine(problem));
        expect(text(fake.lastPayload())).not.toContain(firstLine(PROBLEMS[(i + 1) % PROBLEMS.length]));
    }
});

test("Members picks someone, then Back returns to Moderators", async () => {
    const { fake, calls, click } = await open();
    await click("tab:mod");
    await click("members");
    await click("member", ["u1"]);
    expect(calls).toEqual([["member", "u1"]]);
    await click("back");
    expect(text(fake.lastPayload())).toContain("## Moderators");
});

test("withBack gives a menu without a way out a button back", async () => {
    const stuck = defineView<{ n: number }, void, void>({
        name: "test.stuck",
        initial: () => ({ n: 0 }),
        render: (s, kit) => ({ components: [kit.row(kit.button("add", (b) => b.setLabel(`n${s.n}`)))], allowedMentions: NO_PINGS }),
        on: { add: (c) => void c.state.n++ },
    });
    const { fake, click } = await open({
        openMenu: async (_menu, c) => {
            await c.open(withBack(stuck, "Back to guide"), undefined);
        },
    });
    await click("menu:setup");
    await click("add");
    expect(keys(fake.lastPayload())).toEqual(["add", "toOpener"]);
    await click("toOpener");
    expect(text(fake.lastPayload())).toContain("## Getting started");
});

test("closeAs says where a menu's own Close leads, and changes no other button", async () => {
    const menu = defineView<object, void, void>({
        name: "test.menu",
        initial: () => ({}),
        render: (_s, kit) => ({
            components: [
                kit.row(
                    kit.button("all", (b) => b.setLabel("All")),
                    kit.button("close", (b) => b.setLabel("Close")),
                ),
            ],
            allowedMentions: NO_PINGS,
        }),
        on: { all: () => {}, close: (c) => c.done() },
    });
    const { fake, click } = await open({
        openMenu: async (_menu, c) => {
            await c.open(closeAs(menu, "Back to guide"), undefined);
        },
    });
    await click("menu:setup");
    expect(
        flatten(fake.lastPayload())
            .map((c) => c.label)
            .filter(Boolean),
    ).toEqual(["All", "Back to guide"]);
    await click("close");
    expect(text(fake.lastPayload())).toContain("## Getting started");
});

test("a moderator gets Moderators and Troubleshooting, with only the menus they may open", async () => {
    const { fake, click } = await open({}, "mod");
    expect(text(fake.lastPayload())).toContain("## Moderators");
    const shown = keys(fake.lastPayload());
    expect(shown.filter((k) => k.startsWith("tab:"))).toEqual(["tab:mod", "tab:fix"]);
    expect(
        shown
            .filter((k) => k.startsWith("menu:"))
            .map((k) => k.slice(5))
            .sort(),
    ).toEqual([...MODERATOR_MENUS].sort());
    await click("tab:fix");
    for (const i of PROBLEMS.keys()) {
        await click("problem", [String(i)]);
        expect(keys(fake.lastPayload()).some((k) => k.startsWith("menu:"))).toBe(false);
    }
});

test("opened from Settings, both ways out go back there instead of stacking menus", async () => {
    for (const key of ["close", "menu:settings"]) {
        const calls: string[] = [];
        const fake = createFakeViewTransport();
        const result = fake.run(
            guideView({ openMenu: async (m) => void calls.push(m), openMember: async () => {} }),
            { level: "admin", fromSettings: true },
            OWNER,
        );
        await fake.flush();
        expect(flatten(fake.lastPayload()).some((c) => c.label === "Back to settings")).toBe(true);
        await fake.emit(fake.click(key, OWNER));
        await result;
        expect(calls).toEqual([]);
    }
});
