import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import type { Cog } from "@/types";
import { moduleRows, modulesView } from "./modules.view";

const cog = (name: string, title: string, toggle?: Cog["toggle"]): Cog => ({
    name,
    title,
    description: `${title} things`,
    authors: [],
    toggle,
});
const cogs = [
    cog("core", "General"),
    cog("tickets", "Tickets", { default: false }),
    cog("make", "Make", { default: false }),
    cog("biomehunt", "Biome hunting", { default: true }),
];

test("lists only the cogs with a toggle, defaults first", () => {
    expect(moduleRows(cogs).map((r) => r.name)).toEqual(["biomehunt", "make", "tickets"]);
});

test("a click switches the module and redraws its button", async () => {
    const calls: unknown[] = [];
    const fake = createFakeViewTransport();
    const deps = { isEnabled: (m: string) => m === "biomehunt", setEnabled: async (m: string, on: boolean) => void calls.push([m, on]) };
    void fake.run(modulesView(moduleRows(cogs), deps), undefined, "admin");
    await fake.flush();
    const labels = () => [...JSON.stringify(fake.lastPayload().components).matchAll(/"label":"(On|Off)"/g)].map((m) => m[1]);
    const text = () => JSON.stringify(fake.lastPayload().components);
    expect(labels()).toEqual(["On", "Off", "Off"]);
    expect(text()).toContain("`✅` **Biome hunting**");
    expect(text()).toContain("`❌` **Make**");
    await fake.emit(fake.click("toggle:make", "admin"));
    expect(labels()).toEqual(["On", "On", "Off"]);
    expect(text()).toContain("`✅` **Make**");
    await fake.emit(fake.click("toggle:biomehunt", "admin"));
    expect(labels()).toEqual(["Off", "On", "Off"]);
    expect(calls).toEqual([
        ["make", true],
        ["biomehunt", false],
    ]);
});
