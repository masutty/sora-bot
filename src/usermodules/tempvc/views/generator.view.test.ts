import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import { defaultConfig } from "../settings";
import { generatorView } from "./generator.view";

async function setup(generators: string[], missing: string[] = []) {
    const deps = {
        getConfig: async () => defaultConfig("g"),
        generators: () => generators,
        addGenerator: async (id: string) => void generators.push(id),
        removeGenerator: async (id: string) => void generators.splice(generators.indexOf(id), 1),
        missingPerms: () => missing,
    };
    const fake = createFakeViewTransport();
    void fake.run(generatorView(deps), "vc", "owner");
    await fake.flush();
    const click = (key: string) => fake.emit(fake.click(key, "owner"));
    return { click, json: () => JSON.stringify(fake.lastPayload().components) };
}

test("a channel can be made a generator and back", async () => {
    const generators: string[] = [];
    const t = await setup(generators);
    expect(t.json()).toContain("<#vc> is not a generator");
    await t.click("toggle");
    expect(generators).toEqual(["vc"]);
    expect(t.json()).toContain("<#vc> is a generator");
    await t.click("toggle");
    expect(generators).toEqual([]);
    expect(t.json()).toContain("is not a generator");
});

test("a channel already set by someone else meanwhile is not added twice", async () => {
    const generators: string[] = [];
    const t = await setup(generators);
    generators.push("vc");
    await t.click("toggle");
    expect(generators).toEqual(["vc"]);
    expect(t.json()).toContain("<#vc> is a generator");
});

test("missing permissions are shown", async () => {
    expect((await setup([], ["Move Members"])).json()).toContain("I need **Move Members** there.");
});
