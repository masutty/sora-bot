import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { NetworkStatus } from "../types";
import { macroRoleOptions, SETTINGS_MENUS, type SettingsDeps, type SettingsInput, settingsView } from "./settings.view";

const OWNER = "owner";
const GUILD = "g1";

type Json = {
    type?: number;
    custom_id?: string;
    label?: string;
    disabled?: boolean;
    content?: string;
    components?: Json[];
    accessory?: Json;
};

function flatten(payload: ViewPayload): Json[] {
    const out: Json[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) {
            for (const child of json) walk(child);
            return;
        }
        const obj = json as Json;
        out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}

const text = (payload: ViewPayload) =>
    flatten(payload)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");

const comp = (payload: ViewPayload, key: string): Json => {
    const found = flatten(payload).find((c) => c.custom_id?.endsWith(`:${key}`));
    if (!found) throw new Error(`No component "${key}"`);
    return found;
};

const baseInput = (over: Partial<SettingsInput> = {}): SettingsInput => ({
    guildId: GUILD,
    gapS: 1200,
    idleS: 1800,
    inactiveS: 86400,
    deleteAfterS: 72 * 3600,
    autoCreateCategories: false,
    counterChannelId: null,
    logChannelId: null,
    roles: { active: null, idle: null, inactive: null },
    categoryIds: ["cat1"],
    summary: { finds: [], quotas: 0, weeklyMinimumS: null, shop: { open: false, items: 0 }, flagsOn: 3, network: NetworkStatus.NONE },
    autoDelete: false,
    clearProfileOnAutoDelete: false,
    staffRoles: { admin: [], mod: [] },
    canEditStaff: false,
    ...over,
});

/** Fake deps that only record their calls. */
function fakeDeps(
    opts: {
        canAssign?: boolean;
        discordAdmin?: boolean;
        refusal?: string;
        reloaded?: SettingsInput;
        failRole?: string;
        hidden?: string[];
        /** Another admin picked a role for the level or status while the menu was open. */
        taken?: boolean;
        failDelete?: boolean;
    } = {},
) {
    const calls: unknown[][] = [];
    const rec =
        <T>(name: string, ret?: T) =>
        async (...args: unknown[]) => {
            calls.push([name, ...args]);
            return ret as T;
        };
    const deps: SettingsDeps = {
        updateThresholds: rec("updateThresholds"),
        setGuildRoleForStatus: rec("setGuildRoleForStatus"),
        insertCategory: rec("insertCategory"),
        deleteCategory: rec("deleteCategory", true),
        updateAutoCreateCategories: rec("updateAutoCreateCategories"),
        setAutoDeleteHours: rec("setAutoDeleteHours"),
        setGuildFlag: rec("setGuildFlag"),
        updateCounterChannel: rec("updateCounterChannel"),
        clearCounterChannel: rec("clearCounterChannel"),
        setLogChannel: rec("setLogChannel"),
        clearLogChannel: rec("clearLogChannel"),
        sendLogTest: rec("sendLogTest", "Test posted in <#c9>."),
        forceCounterUpdate: rec("forceCounterUpdate", "Live counter updated."),
        resetGuildConfig: rec("resetGuildConfig"),
        openMenu: async (menu) => void calls.push(["openMenu", menu]),
        openGuide: async () => void calls.push(["openGuide"]),
        saveStaffRoles: rec("saveStaffRoles", opts.hidden ?? []),
        fillStaffRole: rec("fillStaffRole", opts.taken ? null : (opts.hidden ?? [])),
        fillStatusRole: rec("fillStatusRole", !opts.taken),
        deleteRole: async (id) => {
            calls.push(["deleteRole", id]);
            if (opts.failDelete) throw new Error("Missing Permissions");
        },
        createRole: async (kind) => {
            if (opts.failRole === kind) throw new Error("Missing Permissions");
            calls.push(["createRole", kind]);
            return `new-${kind}`;
        },
        isAdministrator: async () => opts.discordAdmin ?? true,
        handOutProblem: async () => opts.refusal ?? null,
        canAssignRole: () => opts.canAssign ?? true,
        reload: async () => opts.reloaded ?? baseInput(),
        counts: async () => ({ active: 12, idle: 4, inactive: 31 }),
    };
    return { deps, calls };
}

async function open(input: SettingsInput = baseInput(), depOpts: Parameters<typeof fakeDeps>[0] = {}) {
    const { deps, calls } = fakeDeps(depOpts);
    const fake = createFakeViewTransport();
    void fake.run(settingsView(deps), input, OWNER);
    await fake.flush();
    return { fake, calls };
}

/** Clicks `key` and answers the modal it opens with `values`. */
async function submitForm(fake: Awaited<ReturnType<typeof open>>["fake"], key: string, values: Record<string, string>) {
    const ack = fake.modalSubmit(OWNER);
    fake.modalResult = async () => ({ values, ack });
    await fake.emit(fake.click(key, OWNER));
}

test("opens on not-ready when there's no category", async () => {
    const { fake } = await open(baseInput({ categoryIds: [] }));
    const t = text(fake.lastPayload());
    expect(t).toContain("NOT READY YET");
    expect(t).toContain("Macro channels");
    expect(t).not.toContain("**Roles**");

    await fake.emit(fake.click("showAll", OWNER));
    expect(text(fake.lastPayload())).toContain("**Roles**");
});

test("overview shows each setting in plain words", async () => {
    const { fake } = await open(baseInput({ roles: { active: "r1", idle: null, inactive: null }, counterChannelId: "c9" }));
    const t = text(fake.lastPayload());
    expect(t).toContain("**Roles**\n🟢 <@&r1>  🟡 Not set  🔴 Not set");
    expect(t).toContain("**Macro channels**\n<#cat1>");
    expect(t).toContain("**Live counter**\n<#c9>");
    expect(t).not.toContain("A session ends");
});

test("Advanced holds the activity times, full categories and reset, and Back returns to the overview", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("edit:advanced", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("A session ends `20m` after the last macro message. Idle `30m` after a session ends, inactive after `24h`.");
    expect(t).toContain("**New category when all are full**");
    expect(t).toContain("**Reset all settings**");
    await fake.emit(fake.click("back", OWNER));
    expect(text(fake.lastPayload())).toContain("## Settings");
});

test("rolesOnly opens on Roles and Back ends the view", async () => {
    const { fake, calls } = await open(baseInput({ rolesOnly: true }));
    expect(text(fake.lastPayload())).toContain("## Roles");
    await fake.emit(fake.click("role:active", OWNER, ["r1"]));
    expect(calls).toEqual([["setGuildRoleForStatus", GUILD, "active", "r1"]]);
    await fake.emit(fake.click("back", OWNER));
    expect(fake.closed).toBe(1);
});

test("activity form saves minutes/hours as seconds; empty fields use defaults", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "edit:activity", { gap: "", idle: "45", inactive: "" });
    expect(calls).toEqual([["updateThresholds", GUILD, 1200, 2700, 86400]]);
    expect(fake.modals.at(-1)?.spec.text).toContain("Leave a field empty to use the default.");
    expect(text(fake.lastPayload())).toContain("Idle `45m`");
});

test("activity form refuses bad input", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "edit:activity", { gap: "", idle: "abc", inactive: "" });
    expect(fake.notifies.at(-1)?.content).toContain("Idle");
    expect(calls).toHaveLength(0);
});

test("a status role select saves the picked role", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("role:active", OWNER, ["r1"]));
    expect(calls).toEqual([["setGuildRoleForStatus", GUILD, "active", "r1"]]);
});

test("clearing a status role select unsets only that status", async () => {
    const { fake, calls } = await open(baseInput({ roles: { active: "r1", idle: "r2", inactive: null } }));
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("role:idle", OWNER, []));
    expect(calls).toEqual([["setGuildRoleForStatus", GUILD, "idle", null]]);
});

test("refuses a role above the bot", async () => {
    const { fake, calls } = await open(baseInput(), { canAssign: false });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("role:active", OWNER, ["r1"]));
    expect(fake.notifies.at(-1)?.content).toBe("I can't give that role - it's above my highest role.");
    expect(calls).toHaveLength(0);
});

test("macro channels select saves only the difference", async () => {
    const { fake, calls } = await open(baseInput({ categoryIds: ["a", "b"] }));
    await fake.emit(fake.click("edit:channels", OWNER));
    await fake.emit(fake.click("categories", OWNER, ["b", "c"]));
    expect(calls).toEqual([
        ["insertCategory", GUILD, "c"],
        ["deleteCategory", GUILD, "a"],
    ]);
});

test("auto-create switch flips", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:advanced", OWNER));
    expect(comp(fake.lastPayload(), "autocreate").label).toBe("Turn on");
    await fake.emit(fake.click("autocreate", OWNER));
    expect(calls).toEqual([["updateAutoCreateCategories", GUILD, true]]);
    expect(comp(fake.lastPayload(), "autocreate").label).toBe("Turn off");
});

test("auto-delete switch writes AUTO_DELETE_ENABLED", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:autodelete", OWNER));
    await fake.emit(fake.click("ad:toggle", OWNER));
    expect(calls).toEqual([["setGuildFlag", GUILD, "AUTO_DELETE_ENABLED", true]]);
});

test("auto-delete hours form saves seconds and refuses bad input", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:autodelete", OWNER));
    await submitForm(fake, "ad:after", { after: "48" });
    expect(calls).toEqual([["setAutoDeleteHours", GUILD, 48 * 3600]]);

    await submitForm(fake, "ad:after", { after: "soon" });
    expect(calls).toHaveLength(1);
    expect(fake.notifies).toHaveLength(1);
});

test("what-it-does writes CLEAR_PROFILE_ON_AUTODELETE", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:autodelete", OWNER));
    await fake.emit(fake.click("ad:what", OWNER));
    expect(comp(fake.lastPayload(), "what:unlink")).toMatchObject({ label: "Chosen", disabled: true });
    await fake.emit(fake.click("what:wipe", OWNER));
    expect(calls).toEqual([["setGuildFlag", GUILD, "CLEAR_PROFILE_ON_AUTODELETE", true]]);
    expect(text(fake.lastPayload())).toContain("Deletes everything");
});

test("counter: picking a channel sets it", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:counter", OWNER));
    await fake.emit(fake.click("counter", OWNER, ["c9"]));
    expect(calls).toEqual([["updateCounterChannel", GUILD, "c9"]]);
});

test("counter: clearing the select disables it", async () => {
    const { fake, calls } = await open(baseInput({ counterChannelId: "c9" }));
    await fake.emit(fake.click("edit:counter", OWNER));
    await fake.emit(fake.click("counter", OWNER, []));
    expect(calls).toEqual([["clearCounterChannel", GUILD]]);
});

test("counter: Refresh now updates it, and asks for a channel first when there is none", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:counter", OWNER));
    await fake.emit(fake.click("refresh", OWNER));
    expect(fake.notifies.at(-1)?.content).toBe("Pick a channel first.");
    expect(calls).toHaveLength(0);

    await fake.emit(fake.click("counter", OWNER, ["c9"]));
    await fake.emit(fake.click("refresh", OWNER));
    expect(calls.at(-1)).toEqual(["forceCounterUpdate", GUILD]);
    expect(fake.notifies.at(-1)?.content).toBe("Live counter updated.");
});

test("log channel row and screen", async () => {
    const { fake, calls } = await open();
    expect(text(fake.lastPayload())).toContain("**Log channel**\nNot set");
    await fake.emit(fake.click("edit:logs", OWNER));
    expect(text(fake.lastPayload())).toContain(
        "Where the bot posts what went wrong on this server, and every fake find. Clear the select to turn it off: `/admin logs` then keeps the last 50 problems.",
    );
    await fake.emit(fake.click("logs:test", OWNER));
    expect(fake.notifies.at(-1)?.content).toBe("Pick a channel first.");
    expect(calls).toHaveLength(0);

    await fake.emit(fake.click("logs", OWNER, ["c9"]));
    expect(calls).toEqual([["setLogChannel", GUILD, "c9"]]);
    await fake.emit(fake.click("logs:test", OWNER));
    expect(calls.at(-1)).toEqual(["sendLogTest", GUILD]);
    expect(fake.notifies.at(-1)?.content).toBe("Test posted in <#c9>.");

    await fake.emit(fake.click("logs", OWNER, []));
    expect(calls.at(-1)).toEqual(["clearLogChannel", GUILD]);
    await fake.emit(fake.click("back", OWNER));
    expect(text(fake.lastPayload())).toContain("**Log channel**\nNot set");
});

test("log channel row shows the channel", async () => {
    const { fake } = await open(baseInput({ logChannelId: "c9" }));
    expect(text(fake.lastPayload())).toContain("**Log channel**\n<#c9>");
});

test("reset all clears the log channel", async () => {
    const { fake } = await open(baseInput({ logChannelId: "c9" }), { reloaded: baseInput({ logChannelId: null, categoryIds: ["cat1"] }) });
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "reset", { confirm: "reset" });
    expect(text(fake.lastPayload())).toContain("**Log channel**\nNot set");
});

test("reset needs the word reset", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "reset", { confirm: "nope" });
    expect(calls).toHaveLength(0);
    expect(fake.notifies).toHaveLength(1);

    await submitForm(fake, "reset", { confirm: "reset" });
    expect(calls).toEqual([
        ["resetGuildConfig", GUILD],
        ["setGuildFlag", GUILD, "AUTO_DELETE_ENABLED", false],
        ["setGuildFlag", GUILD, "CLEAR_PROFILE_ON_AUTODELETE", false],
    ]);
});

test("reset reloads the settings and lands on the not-ready screen", async () => {
    const { fake } = await open(baseInput(), { reloaded: baseInput({ categoryIds: [] }) });
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "reset", { confirm: "reset" });
    expect(text(fake.lastPayload())).toContain("NOT READY YET");
});

test("Close ends the view", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("close", OWNER));
    expect(fake.closed).toBe(1);
});

test("counter screen previews the real counts", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("edit:counter", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("Active: `12`");
    expect(t).toContain("Idle: `4`");
    expect(t).toContain("Inactive: `31`");
});

test("durations show as hours, and Back from What it does returns to Auto-delete", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("edit:autodelete", OWNER));
    expect(text(fake.lastPayload())).toContain("`72h` inactive");
    await fake.emit(fake.click("ad:what", OWNER));
    await fake.emit(fake.click("back:autodelete", OWNER));
    expect(text(fake.lastPayload())).toContain("**Auto-delete inactive members**");
});

test("activity form is prefilled with the current values, so editing one keeps the others", async () => {
    const { fake, calls } = await open(baseInput({ gapS: 900, idleS: 1800, inactiveS: 48 * 3600 }));
    await fake.emit(fake.click("edit:advanced", OWNER));
    await submitForm(fake, "edit:activity", { gap: "15", idle: "45", inactive: "48" });
    const fields = fake.modals.at(-1)?.spec.fields ?? [];
    expect(fields.map((f) => f.value)).toEqual(["15", "30", "48"]);
    expect(calls).toEqual([["updateThresholds", GUILD, 900, 2700, 172800]]);
});

test("Discord administrators get the Staff tab, and a pick is saved per level", async () => {
    const { fake, calls } = await open(baseInput({ canEditStaff: true }));
    await fake.emit(fake.click("edit:roles", OWNER));
    expect(text(fake.lastPayload())).toContain("Who can use the bot's staff menus.");
    await fake.emit(fake.click("staff:mod", OWNER, ["m1", "m2"]));
    expect(calls).toEqual([["saveStaffRoles", "mod", ["m1", "m2"]]]);
    await fake.emit(fake.click("staff:admin", OWNER, [GUILD]));
    expect(calls).toHaveLength(1);
    expect(fake.notifies.at(-1)?.content).toContain("That role is everyone");
    await fake.emit(fake.click("roles:activity", OWNER));
    expect(text(fake.lastPayload())).toContain("Macro active");
    await fake.emit(fake.click("back", OWNER));
    expect(text(fake.lastPayload())).toContain("Staff <@&m1> <@&m2>");
});

test("a staff administrator sees only the activity roles", async () => {
    const { fake } = await open(baseInput({ staffRoles: { admin: ["a1"], mod: [] } }));
    expect(text(fake.lastPayload())).not.toContain("<@&a1>");
    await fake.emit(fake.click("edit:roles", OWNER));
    expect(text(fake.lastPayload())).toContain("Macro active");
    expect(flatten(fake.lastPayload()).some((c) => c.label === "Staff")).toBe(false);
});

test("staff roles don't change once Discord's Administrator is gone", async () => {
    const { fake, calls } = await open(baseInput({ canEditStaff: true }), { discordAdmin: false });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("staff:admin", OWNER, ["a1"]));
    expect(calls).toEqual([]);
});

test("a role its picker couldn't give is refused as a status role", async () => {
    const { fake, calls } = await open(baseInput(), { refusal: "Your highest role is not above that role." });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("role:active", OWNER, ["r1"]));
    expect(calls).toEqual([]);
    expect(fake.notifies.at(-1)?.content).toContain("Your highest role");
});

test("Create them for me fills only the empty staff roles, for Discord administrators", async () => {
    const input = baseInput({ canEditStaff: true, staffRoles: { admin: ["a1"], mod: [] } });
    const { fake, calls } = await open(input);
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("roles:create", OWNER));
    expect(calls).toEqual([
        ["createRole", "mod"],
        ["fillStaffRole", "mod", "new-mod"],
    ]);
    expect(comp(fake.lastPayload(), "roles:create").disabled).toBe(true);
    expect(fake.notifies.at(-1)?.content).toBe("Created <@&new-mod>. The names just make them easy to find, so rename them if you like.");

    const refused = await open(input, { discordAdmin: false });
    await refused.fake.emit(refused.fake.click("edit:roles", OWNER));
    await refused.fake.emit(refused.fake.click("roles:create", OWNER));
    expect(refused.calls).toEqual([]);
});

test("Create them for me keeps the activity roles it made when a later one fails", async () => {
    const { fake, calls } = await open(baseInput(), { failRole: "idle" });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("roles:create", OWNER));
    expect(calls).toEqual([
        ["createRole", "active"],
        ["fillStatusRole", "active", "new-active"],
    ]);
    expect(fake.notifies.at(-1)?.content).toContain("Created <@&new-active>.");
    expect(fake.notifies.at(-1)?.content).toContain("Manage Roles");
    expect(comp(fake.lastPayload(), "roles:create").disabled).toBe(false);
});

test("Create them for me keeps the roles another admin picked meanwhile, and deletes its own", async () => {
    const reloaded = baseInput({ staffRoles: { admin: ["a1"], mod: ["theirs"] } });
    const input = baseInput({ canEditStaff: true, staffRoles: { admin: ["a1"], mod: [] } });
    const { fake, calls } = await open(input, { taken: true, reloaded });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("roles:create", OWNER));
    expect(calls).toEqual([
        ["createRole", "mod"],
        ["fillStaffRole", "mod", "new-mod"],
        ["deleteRole", "new-mod"],
    ]);
    expect(JSON.stringify(comp(fake.lastPayload(), "staff:mod"))).toContain("theirs");
    expect(fake.notifies.at(-1)?.content).toBe("Another admin already picked a role here, so I kept theirs.");

    const stuck = await open(input, { taken: true, reloaded, failDelete: true });
    await stuck.fake.emit(stuck.fake.click("edit:roles", OWNER));
    await stuck.fake.emit(stuck.fake.click("roles:create", OWNER));
    expect(stuck.fake.notifies.at(-1)?.content).toContain("I couldn't delete <@&new-mod>, which nothing uses.");
});

test("the bot's own roles carry its name and no permissions", () => {
    expect(macroRoleOptions("sora", "mod")).toEqual({ name: "sora: Macro Moderator", permissions: [], hoist: false, mentionable: false });
    expect(macroRoleOptions("sora", "active")).toMatchObject({ name: "sora: Macro Active", colors: { primaryColor: 0x3ba55d } });
});

test("a channel the staff roles couldn't be let into is named, and the roles stay saved", async () => {
    const { fake, calls } = await open(baseInput({ canEditStaff: true }), { hidden: ["c1"] });
    await fake.emit(fake.click("edit:roles", OWNER));
    await fake.emit(fake.click("staff:mod", OWNER, ["m1"]));
    expect(calls).toEqual([["saveStaffRoles", "mod", ["m1"]]]);
    expect(fake.notifies.at(-1)?.content).toContain("I couldn't change who sees <#c1>.");
});

test("the overview shows what the other menus have set, warns about blocked channels, and fits 40 components", async () => {
    const { fake } = await open(
        baseInput({
            summary: {
                finds: [
                    { key: "rare", channelIds: ["c1", "c2"], blocked: ["c2"] },
                    { key: "merchant", channelIds: ["a", "b", "c", "d", "e"], blocked: [] },
                    { key: "rest", channelIds: [], blocked: [] },
                ],
                quotas: 1,
                weeklyMinimumS: 36000,
                shop: { open: true, items: 5 },
                flagsOn: 3,
                network: NetworkStatus.NONE,
            },
        }),
    );
    const t = text(fake.lastPayload());
    expect(t).toContain("Rares: ⚠️ I can't post in <#c2>\nMerchants: <#a> <#b> <#c> and 2 more\nEverything else: Not set");
    expect(t).toContain("**Quotas**\n1 role, weekly minimum `10h`");
    expect(t).toContain("**Shop**\nOpen, 5 items");
    expect(t).toContain("**Flags**\n3 of ");
    expect(flatten(fake.lastPayload()).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
});

test("another menu opens on the same message, and its changes show on return", async () => {
    const after = baseInput({ summary: { ...baseInput().summary, shop: { open: true, items: 1 } } });
    const { fake, calls } = await open(baseInput(), { reloaded: after });
    const onOverview = SETTINGS_MENUS.filter((menu) => menu !== "linkCategory");
    for (const menu of onOverview) await fake.emit(fake.click(`menu:${menu}`, OWNER));
    expect(calls).toEqual(onOverview.map((menu) => ["openMenu", menu]));
    expect(text(fake.lastPayload())).toContain("**Shop**\nOpen, 1 item");
    await fake.emit(fake.click("guide", OWNER));
    expect(calls.at(-1)).toEqual(["openGuide"]);
    // Linking existing channels sits with the macro channels.
    await fake.emit(fake.click("edit:channels", OWNER));
    await fake.emit(fake.click("menu:linkCategory", OWNER));
    expect(calls.at(-1)).toEqual(["openMenu", "linkCategory"]);
    expect(text(fake.lastPayload())).toContain("## Macro channels");
});

test("opened from the guide, it only goes back there", async () => {
    const { fake } = await open(baseInput({ fromGuide: true }));
    expect(comp(fake.lastPayload(), "close").label).toBe("Back to guide");
    expect(flatten(fake.lastPayload()).some((c) => c.custom_id?.endsWith(":guide"))).toBe(false);
});

test("the overview has the Network and still fits in 40 components", async () => {
    const { fake, calls } = await open();
    expect(text(fake.lastPayload())).toContain("**Network**\nNot in it");
    expect(flatten(fake.lastPayload()).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
    await fake.emit(fake.click("menu:network", OWNER));
    expect(calls).toContainEqual(["openMenu", "network"]);
});

test("activity times under the minimum are refused, and the form says the minimum", async () => {
    const { fake, calls } = await open(baseInput());
    await fake.emit(fake.click("edit:advanced", OWNER));
    for (const [values, message] of [
        [{ gap: "4", idle: "45", inactive: "48" }, "Session gap must be at least 5 minutes."],
        [{ gap: "5", idle: "1", inactive: "48" }, "Idle after must be at least 5 minutes."],
        [{ gap: "5", idle: "5", inactive: "30m" }, "Inactive after must be at least 1 hour."],
    ] as const) {
        await submitForm(fake, "edit:activity", values);
        expect(fake.notifies.at(-1)?.content).toBe(message);
    }
    expect(calls).toEqual([]);
    expect(JSON.stringify(fake.modals.at(-1)?.spec)).toContain("The minimum is 5 minutes for the first two, and 1 hour for inactive.");
    await submitForm(fake, "edit:activity", { gap: "5", idle: "5", inactive: "1" });
    expect(calls).toEqual([["updateThresholds", GUILD, 300, 300, 3600]]);
});
