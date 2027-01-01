import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import { defaultConfig } from "../settings";
import type { GuildConfig } from "../types";
import { flagsView } from "./flags.view";

async function setup(back = true, setterLacks: string[] = []) {
    const saved: unknown[] = [];
    let config: GuildConfig = { ...defaultConfig("g"), flags: { LOG_CHANNELS: true } };
    const fake = createFakeViewTransport();
    const result = fake.run(
        flagsView(
            {
                save: async (patch) => {
                    saved.push(patch);
                    config = { ...config, ...patch };
                    return config;
                },
                lacks: (perms) => (perms.includes("ManageMessages") ? ["Manage Messages"] : []),
                setterLacks: async (perms) => perms.filter((perm) => setterLacks.includes(perm)),
            },
            { back },
        ),
        config,
    );
    await fake.flush();
    const click = async (key: string, values?: string[]) => {
        await fake.emit(fake.click(key, "owner", values));
        await fake.flush();
    };
    const json = () => JSON.stringify(fake.lastPayload().components);
    return { fake, saved, click, json, result };
}

test("shows 5 flags per page and at most 40 components", async () => {
    const t = await setup();
    expect(t.json().match(/toggle:/g)).toHaveLength(4);
    expect(t.json()).toContain("open:OWNER_PERMS");
    expect(t.json().match(/"type":\d+/g)?.length).toBeLessThanOrEqual(40);
    await t.click("next");
    expect(t.json()).toContain("LOG_CHANNELS");
    expect(t.json().match(/toggle:/g)).toHaveLength(3);
});

test("a toggle asks first: Cancel changes nothing, confirm saves only that key", async () => {
    const t = await setup();
    await t.click("next");
    await t.click("toggle:CLOSE_ON_BLOCK");
    expect(t.json()).toContain("Turn on this flag?");
    await t.click("no");
    expect(t.saved).toEqual([]);
    await t.click("toggle:CLOSE_ON_BLOCK");
    await t.click("yes");
    expect(t.saved).toEqual([{ flags: { LOG_CHANNELS: true, CLOSE_ON_BLOCK: true } }]);
});

test("Back returns the current settings", async () => {
    const t = await setup();
    await t.click("back");
    expect(await t.result).toMatchObject({ flags: { LOG_CHANNELS: true } });
});

test("OWNER_PERMS has its own screen to turn it off and pick the permissions", async () => {
    const t = await setup();
    await t.click("open:OWNER_PERMS");
    expect(t.json()).toContain("Move Members");
    await t.click("perms", ["MoveMembers", "ManageMessages"]);
    expect(t.saved).toEqual([{ owner_perms: ["MoveMembers", "ManageMessages"] }]);
    expect(t.json()).toContain("I need **Manage Messages**");
    await t.click("perms", []);
    expect(t.saved.at(-1)).toEqual({ owner_perms: [] });
    await t.click("toggle:OWNER_PERMS");
    await t.click("yes");
    expect(t.saved.at(-1)).toEqual({ flags: { LOG_CHANNELS: true, OWNER_PERMS: false } });
    await t.click("back");
    expect(t.json()).toContain("## Flags");
});

test("owner permissions can only be given by someone who has them", async () => {
    const t = await setup(true, ["MuteMembers", "MoveMembers"]);
    await t.click("open:OWNER_PERMS");
    await t.click("perms", ["MuteMembers"]);
    expect(t.saved).toEqual([]);
    await t.click("perms", ["ManageMessages"]);
    expect(t.saved).toEqual([{ owner_perms: ["ManageMessages"] }]);

    const on = await setup(true, ["MoveMembers"]);
    await on.click("open:OWNER_PERMS");
    await on.click("perms", []);
    await on.click("toggle:OWNER_PERMS");
    await on.click("yes");
    expect(on.saved.at(-1)).toMatchObject({ flags: { OWNER_PERMS: false } });
    await on.click("toggle:OWNER_PERMS");
    await on.click("yes");
    expect(on.saved.at(-1)).toMatchObject({ flags: { OWNER_PERMS: true } });
});

test("opened on its own, the list has no Back", async () => {
    const t = await setup(false);
    expect(t.json()).not.toContain('"Back"');
    await t.click("open:OWNER_PERMS");
    expect(t.json()).toContain('"Back"');
});
