import { expect, test } from "bun:test";
import { createFakeViewTransport, UserFacingError, type ViewPayload } from "@/define";
import { CREATE_FAILED } from "../services/channel.service";
import { type Configs, defaultConfig, type Kind, type MessageConfig } from "../types";
import { parseColor, parseImageUrl, type WelcomeDeps, welcomeView } from "./welcome.view";

const OWNER = "owner";

function nodes(payload: ViewPayload): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) return void json.forEach(walk);
        const obj = json as Record<string, unknown>;
        if (typeof obj.type === "number") out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}

const text = (p: ViewPayload) =>
    nodes(p)
        .map((n) => (typeof n.content === "string" ? n.content : ""))
        .join("\n");
const byKey = (p: ViewPayload, key: string) => nodes(p).find((n) => typeof n.custom_id === "string" && n.custom_id.endsWith(`:${key}`));

function setup(over: Partial<Record<Kind, Partial<MessageConfig>>> = {}) {
    const configs: Configs = {
        welcome: { ...defaultConfig("welcome"), ...over.welcome },
        goodbye: { ...defaultConfig("goodbye"), ...over.goodbye },
    };
    const channels = new Set(["c1", "c2"]);
    const log = { created: [] as string[], deleted: [] as string[], sent: [] as unknown[], saved: [] as unknown[] };
    const state = { admin: true };
    const deps: WelcomeDeps = {
        load: async () => structuredClone(configs),
        save: async (kind, patch) => {
            log.saved.push([kind, patch]);
            Object.assign(configs[kind], patch);
            return { ...configs[kind] };
        },
        turnOn: async (kind) => {
            if (!configs[kind].channelId) return false;
            configs[kind].enabled = true;
            return true;
        },
        fillChannel: async (kind, channelId, replacing) => {
            if (configs[kind].channelId !== replacing) return false;
            configs[kind].channelId = channelId;
            return true;
        },
        channelProblem: (id) => (channels.has(id) ? null : { type: "gone" }),
        isPostable: (id) => channels.has(id),
        createChannel: async (name) => {
            log.created.push(name);
            const id = `new${log.created.length}`;
            channels.add(id);
            return id;
        },
        deleteChannel: async (id) => void log.deleted.push(id),
        send: async (channelId, message) => void log.sent.push([channelId, message]),
        isAdmin: async () => state.admin,
        sample: () => ({
            person: { id: "111", username: "ana", displayName: "Ana", avatarUrl: "https://cdn.test/a.png" },
            server: { name: "Home", memberCount: 3 },
        }),
    };
    const fake = createFakeViewTransport();
    const run = async () => {
        void fake.run(welcomeView(deps), undefined, OWNER);
        await fake.flush();
    };
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    const submit = async (key: string, values: Record<string, string>) => {
        fake.modalResult = async () => ({ values, ack: fake.modalSubmit(OWNER) });
        await click(key);
    };
    const notices = () => JSON.stringify(fake.notifies);
    return { configs, channels, log, state, deps, fake, run, click, submit, notices };
}

test("the overview shows both messages", async () => {
    const t = setup({ welcome: { enabled: true, channelId: "c1", style: "plain" } });
    await t.run();
    expect(text(t.fake.lastPayload())).toContain("On, posting in <#c1> as plain text.");
    expect(text(t.fake.lastPayload())).toContain("Off. It will post as a container once it has a channel.");
});

test("Create channel makes one for that message only, and doesn't turn it on", async () => {
    const t = setup();
    await t.run();
    expect(byKey(t.fake.lastPayload(), "create")).toBeUndefined();
    await t.click("edit:goodbye");
    await t.click("create");
    expect(t.log.created).toEqual(["goodbye"]);
    expect(t.configs.goodbye).toMatchObject({ channelId: "new1", enabled: false });
    expect(t.configs.welcome.channelId).toBeNull();
    expect(byKey(t.fake.lastPayload(), "create")?.disabled).toBe(true);
});

test("a second press reuses the channel", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:goodbye");
    await t.click("create");
    await t.click("channel", []);
    await t.click("create");
    expect(t.log.created).toHaveLength(1);
    expect(t.configs.goodbye.channelId).toBe("new1");
});

test("a channel is deleted when saving it fails", async () => {
    const t = setup();
    t.deps.fillChannel = async () => Promise.reject(new Error("db down"));
    await t.run();
    await t.click("edit:welcome");
    await t.click("create");
    expect(t.log.deleted).toEqual(["new1"]);
});

test("without Manage Channels the permission is explained", async () => {
    const t = setup();
    t.deps.createChannel = async () => Promise.reject(new UserFacingError(CREATE_FAILED));
    await t.run();
    await t.click("edit:welcome");
    await t.click("create");
    expect(t.notices()).toContain("Manage Channels");
    expect(t.configs.welcome.enabled).toBe(false);
});

test("turning on without a channel says what is missing", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    await t.click("toggle");
    expect(t.notices()).toContain("needs a channel");
    expect(t.configs.welcome.enabled).toBe(false);
});

test("someone who lost Administrator changes nothing", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    t.state.admin = false;
    await t.click("style");
    expect(t.log.saved).toEqual([]);
    expect(t.notices()).toContain("Administrator");
});

test("someone who loses Administrator while typing saves nothing", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    t.fake.modalResult = async () => {
        t.state.admin = false;
        return { values: { text: "late" }, ack: t.fake.modalSubmit(OWNER) };
    };
    await t.click("message");
    expect(t.log.saved).toEqual([]);
    expect(t.notices()).toContain("Administrator");
});

test("a channel from elsewhere is refused", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    await t.click("channel", ["other"]);
    expect(t.log.saved).toEqual([]);
});

test("a refused color and image come back in the form", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    await t.submit("look", { color: "red", image: "http://a.test/b.png" });
    expect(t.log.saved).toEqual([]);
    expect(t.notices()).toContain("http://a.test/b.png");
    t.fake.modalResult = async () => null;
    await t.click("look");
    const shown = JSON.stringify(t.fake.modals.at(-1));
    expect(shown).toContain('"value":"red"');
    expect(shown).toContain('"value":"http://a.test/b.png"');
});

test("a message is saved, previewed, and reset only after confirming", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    await t.submit("message", { text: "Hi {userdisplay}" });
    expect(text(t.fake.lastPayload())).toContain("Hi Ana");
    await t.click("reset");
    expect(t.configs.welcome.template).toBe("Hi {userdisplay}");
    await t.click("yes");
    expect(t.configs.welcome.template).toBeNull();
});

test("a blank message is refused", async () => {
    const t = setup();
    await t.run();
    await t.click("edit:welcome");
    await t.submit("message", { text: "   " });
    expect(t.log.saved).toEqual([]);
    expect(t.notices()).toContain("can't be empty");
});

test("a test goes to the channel without pinging", async () => {
    const t = setup({ goodbye: { channelId: "c2", style: "plain" } });
    await t.run();
    await t.click("edit:goodbye");
    await t.click("test");
    expect(t.log.sent).toEqual([["c2", { content: expect.stringContaining("User <@111> left"), allowedMentions: { parse: [] } }]]);
});

test("the longest editor screen stays inside Discord's limits", async () => {
    const t = setup({
        goodbye: { enabled: true, channelId: "c1", template: "x".repeat(1500), imageUrl: "https://a.test/b.png" },
    });
    t.deps.channelProblem = () => ({ type: "permissions", names: "View Channel, Send Messages and Embed Links" });
    await t.run();
    await t.click("edit:goodbye");
    const payload = t.fake.lastPayload();
    expect(nodes(payload).length).toBeLessThanOrEqual(40);
    expect(text(payload).length).toBeLessThanOrEqual(4000);
    expect(text(payload)).toContain("I'm missing");
});

test("colors and image addresses are checked", () => {
    expect(parseColor("#000000")).toBe(0);
    expect(parseColor("5865F2")).toBe(0x5865f2);
    expect(parseColor("")).toBeNull();
    expect(parseColor("blue")).toBeUndefined();
    expect(parseImageUrl("https://a.test/b.png")).toBe("https://a.test/b.png");
    expect(parseImageUrl("http://a.test/b.png")).toBeUndefined();
    expect(parseImageUrl("https://nodot")).toBeUndefined();
    expect(parseImageUrl("not a url")).toBeUndefined();
});
