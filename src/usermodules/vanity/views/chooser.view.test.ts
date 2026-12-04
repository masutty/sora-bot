import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { type ChooserDeps, chooserView } from "./chooser.view";

const text = (p: ViewPayload) => JSON.stringify(p.components);
type Select = { type: number; options?: { value: string; default?: boolean }[]; max_values?: number };
const selectOf = (p: ViewPayload): Select | undefined => {
    const find = (node: unknown): Select | undefined => {
        if (!node || typeof node !== "object") return undefined;
        if ((node as Select).type === 3) return node as Select;
        const kids = (node as { components?: unknown[] }).components ?? (Array.isArray(node) ? node : []);
        for (const kid of kids) {
            const hit = find(kid);
            if (hit) return hit;
        }
        return undefined;
    };
    return find(JSON.parse(text(p)));
};

function setup(count: number, on: string[] = []) {
    const calls: { pageRoles: string[]; picked: string[] }[] = [];
    const deps: ChooserDeps = {
        roleName: (id) => `Role ${id}`,
        apply: async (input) => {
            calls.push({ pageRoles: input.pageRoles, picked: input.picked });
            return { text: `Added <@&${input.picked[0]}>.`, on: input.picked };
        },
    };
    const roles = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, on: on.includes(`r${i}`) }));
    const fake = createFakeViewTransport();
    void fake.run(chooserView(deps), { guildId: "g", userId: "u", roles, unreachable: [] }, "u");
    return { fake, calls };
}

test("25 roles fit on one page, with no pagination", async () => {
    const { fake } = setup(25, ["r3"]);
    await fake.flush();
    const select = selectOf(fake.lastPayload());
    expect(select?.options).toHaveLength(25);
    expect(select?.max_values).toBe(25);
    expect(select?.options?.find((o) => o.value === "r3")?.default).toBe(true);
    expect(text(fake.lastPayload())).not.toContain("1 / ");
});

test("30 roles make two pages, and a pick on page 2 only sends page 2's roles", async () => {
    const { fake, calls } = setup(30);
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("1 / 2");
    await fake.emit(fake.click("next", "u"));
    expect(selectOf(fake.lastPayload())?.options).toHaveLength(5);
    await fake.emit(fake.click("roles", "u", ["r27"]));
    expect(calls).toEqual([{ pageRoles: ["r25", "r26", "r27", "r28", "r29"], picked: ["r27"] }]);
    expect(text(fake.lastPayload())).toContain("Added <@&r27>.");
    expect(selectOf(fake.lastPayload())?.options?.find((o) => o.value === "r27")?.default).toBe(true);
});

test("roles the bot can't give are named, not offered", async () => {
    const fake = createFakeViewTransport();
    void fake.run(
        chooserView({ roleName: (id) => id, apply: async () => ({ text: "", on: [] }) }),
        { guildId: "g", userId: "u", roles: [{ id: "a", on: false }], unreachable: ["x", "y"] },
        "u",
    );
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("I can't give <@&x> and <@&y> anymore, so they're not in the list.");
});

test("a role that failed stays shown as off", async () => {
    const fake = createFakeViewTransport();
    void fake.run(
        chooserView({ roleName: (id) => id, apply: async () => ({ text: "I couldn't change <@&a>, so check my role position.", on: [] }) }),
        { guildId: "g", userId: "u", roles: [{ id: "a", on: false }], unreachable: [] },
        "u",
    );
    await fake.flush();
    await fake.emit(fake.click("roles", "u", ["a"]));
    expect(selectOf(fake.lastPayload())?.options?.[0]?.default).toBeFalsy();
    expect(text(fake.lastPayload())).toContain("I couldn't change <@&a>");
});
