import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import type { LinkRequest, LinkResult } from "../services/channel-link.service";
import type { ScannedChannel } from "../services/channel-scan.service";
import { BiomeHuntError } from "../types";
import { type LinkCategoryDeps, linkCategoryView } from "./link-category.view";
import { type LinkChannelDeps, linkChannelView } from "./link-channel.view";

const OWNER = "owner";
type Json = {
    type?: number;
    content?: string;
    label?: string;
    custom_id?: string;
    disabled?: boolean;
    style?: number;
    accent_color?: number;
} & {
    components?: Json[];
    accessory?: Json;
};

function flatten(payload: ViewPayload): Json[] {
    const walk = (node: unknown): Json[] => {
        const raw = node as { toJSON?: () => Json } & Json;
        const json = typeof raw.toJSON === "function" ? raw.toJSON() : raw;
        return [json, ...(json.components ?? []).flatMap(walk), ...(json.accessory ? walk(json.accessory) : [])];
    };
    return (payload.components ?? []).flatMap(walk);
}
const text = (p: ViewPayload) =>
    flatten(p)
        .flatMap((c) => c.content ?? [])
        .join("\n");
const labels = (p: ViewPayload) => flatten(p).flatMap((c) => c.label ?? []);
const comp = (p: ViewPayload, key: string) => flatten(p).find((c) => c.custom_id?.endsWith(`:${key}`));

const hook = (id: string, url: string | null = null) => ({ id, name: id, createdAt: new Date(0), url });
const channel = (channelId: string, over: Partial<ScannedChannel> = {}): ScannedChannel => ({
    channelId,
    missing: [],
    webhooks: [hook(`w-${channelId}`)],
    webhookId: `w-${channelId}`,
    suggestedMemberId: channelId,
    linkedTo: null,
    linkedForeign: false,
    ...over,
});

const linked = (request: LinkRequest): LinkResult => {
    const { webhook } = request;
    const base = { channelId: request.channelId, memberId: request.memberId, oldFailed: null, noAccess: false };
    if (webhook.use !== "new") return { ...base, foreign: webhook.use === "existing" && !webhook.url, webhook: "same", url: null };
    return webhook.dm
        ? { ...base, foreign: false, webhook: "sent", url: null }
        : { ...base, foreign: false, webhook: "notSent", url: `https://hook/${request.channelId}` };
};

// --- /admin link-channel ---

async function openChannel(
    scan: Partial<ScannedChannel>,
    opts: { old?: string; same?: boolean; current?: "ours" | "foreign" | "gone"; link?: LinkChannelDeps["link"] } = {},
) {
    const requests: LinkRequest[] = [];
    const fake = createFakeViewTransport();
    const run = fake.run(
        linkChannelView({
            scan: async (id) => channel(id, scan),
            currentChannel: async () => opts.old ?? null,
            currentWebhook: async () => opts.current ?? "ours",
            link: async (request) => {
                requests.push(request);
                return opts.link ? opts.link(request) : linked(request);
            },
        }),
        { channelId: "c", memberId: "m", sameWebhook: opts.same ?? null },
        OWNER,
    );
    run.catch(() => {});
    await fake.flush();
    return { fake, requests, run };
}

test("link-channel: same_webhook keeps the only webhook without asking, and says what that depends on", async () => {
    const { fake, requests } = await openChannel({}, { same: true });
    expect(requests).toEqual([{ channelId: "c", memberId: "m", webhook: { use: "existing", id: "w-c", url: null }, move: null }]);
    expect(text(fake.lastPayload())).toBe(
        "✅ <#c> is now <@m>'s macro channel. The webhook stays the same.\nKeep the other bot in the server. If it leaves, Discord deletes this webhook and their macro stops.",
    );
    // Not when it isn't a bot's.
    const ours = await openChannel({ webhooks: [hook("w-c", "url")] }, { same: true });
    expect(text(ours.fake.lastPayload())).not.toContain("other bot");
});

test("link-channel: asks which webhook the macro uses when it can't tell", async () => {
    const { fake, requests } = await openChannel({ webhooks: [hook("w1"), hook("w2")], webhookId: null }, { same: true });
    expect(text(fake.lastPayload())).toBe("### <#c> has 2 webhooks\nWhich one does the macro use?");
    await fake.emit(fake.click("webhook", OWNER, ["w2"]));
    expect(requests[0]?.webhook).toEqual({ use: "existing", id: "w2", url: null });
});

test("link-channel: makes a new webhook unless told to keep the one there is", async () => {
    for (const { fake, requests } of [
        await openChannel({}),
        await openChannel({}, { same: false }),
        await openChannel({ webhooks: [], webhookId: null }, { same: true }),
    ]) {
        expect(requests).toEqual([]);
        expect(labels(fake.lastPayload())).toEqual(["Create and DM them", "Create, don't DM them", "Cancel"]);
        await fake.emit(fake.click("createOnly", OWNER));
        expect(text(fake.lastPayload())).toContain("They can get the new webhook with `/webhook`.");
        // The link is a secret: only in the private answer.
        expect(JSON.stringify(flatten(fake.lastPayload()))).not.toContain("https://hook");
        await fake.emit(fake.click("show", OWNER));
        expect(fake.notifies.at(-1)?.content).toContain("https://hook/c");
    }
});

test("link-channel: cancel does nothing", async () => {
    const { fake, requests } = await openChannel({ webhooks: [], webhookId: null });
    await fake.emit(fake.click("cancel", OWNER));
    expect(requests).toEqual([]);
    expect(labels(fake.lastPayload())).toEqual([]);
});

test("link-channel: a member with a macro channel is moved only after the admin confirms how", async () => {
    const { fake, requests } = await openChannel({}, { old: "old" });
    expect(requests).toEqual([]);
    expect(text(fake.lastPayload())).toContain("### Move <@m> to <#c>?");
    expect(text(fake.lastPayload())).not.toContain("DM them the new webhook");
    await fake.emit(fake.click("move:keep", OWNER));
    expect(text(fake.lastPayload())).toContain("DM them the new webhook");
    await fake.emit(fake.click("move:old", OWNER, ["delete"]));
    expect(comp(fake.lastPayload(), "move")?.style).toBe(4);
    await fake.emit(fake.click("move", OWNER));
    expect(requests).toEqual([{ channelId: "c", memberId: "m", webhook: { use: "new", dm: true }, move: "delete" }]);
});

test("link-channel: a webhook that is gone can't be kept", async () => {
    const { fake, requests } = await openChannel({}, { old: "old", current: "gone" });
    expect(comp(fake.lastPayload(), "move:keep")).toBeUndefined();
    await fake.emit(fake.click("move", OWNER));
    expect(requests[0]?.webhook).toEqual({ use: "new", dm: true });
});

test("link-channel: moving keeps our own webhook by default, but not another bot's", async () => {
    const ours = await openChannel({}, { old: "old" });
    await ours.fake.emit(ours.fake.click("move", OWNER));
    expect(ours.requests[0]?.webhook).toEqual({ use: "moved" });
    const foreign = await openChannel({}, { old: "old", current: "foreign" });
    expect(text(foreign.fake.lastPayload())).toContain("They get a new webhook");
    await foreign.fake.emit(foreign.fake.click("move:keep", OWNER));
    expect(text(foreign.fake.lastPayload())).toContain("Keep the other bot in the server.");
});

test("link-channel: refuses a linked channel and one the bot can't use", async () => {
    await expect((await openChannel({ linkedTo: "bia" })).run).rejects.toThrow("<#c> is already <@bia>'s macro channel.");
    await expect((await openChannel({ missing: ["Manage Webhooks"] })).run).rejects.toThrow("I need **Manage Webhooks** in <#c>.");
});

test("link-channel: a failure is told and the question stays", async () => {
    const link = () => Promise.reject(new BiomeHuntError("No room."));
    const { fake } = await openChannel({ webhooks: [], webhookId: null }, { link });
    await fake.emit(fake.click("createDm", OWNER));
    expect(fake.notifies.at(-1)?.content).toBe("No room.");
    expect(labels(fake.lastPayload())).toContain("Create and DM them");
});

// --- /admin link-category ---

async function openCategory(channels: ScannedChannel[], over: Partial<LinkCategoryDeps> = {}, back?: string) {
    const requests: LinkRequest[] = [];
    const fake = createFakeViewTransport();
    void fake.run(
        linkCategoryView({
            botName: "fencebot",
            scan: async () => channels,
            currentChannels: async () => new Map([["bia", "bia-old"]]),
            memberProblem: async (id) => (id === "robot" ? "A bot can't have a macro channel." : null),
            currentWebhook: async () => "ours",
            pause: async () => {},
            replace: async (memberId, channelId) => linked({ channelId, memberId, webhook: { use: "new", dm: true }, move: null }),
            link: async (request) => {
                requests.push(request);
                return linked(request);
            },
            ...over,
        }),
        back ? { back } : {},
        OWNER,
    );
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    await click("category", ["cat"]);
    return { fake, requests, click, now: () => text(fake.lastPayload()) };
}

test("link-category: keeping the webhooks, says what each channel needs, with those needing the admin first and linked ones last", async () => {
    const { fake, now, click } = await openCategory([
        channel("ana", { linkedTo: "ana" }),
        channel("leo"),
        channel("x", { suggestedMemberId: null }),
        channel("nina", { webhooks: [], webhookId: null }),
        channel("bia"),
    ]);
    await click("keep");
    expect(now()).toBe(
        [
            "### Link channels\n5 channels in <#cat>",
            "**Current webhooks**\nNobody changes anything in their macro. Keep the other bot in the server. If it leaves, Discord deletes the webhooks it made and these macros stop.",
            "<#x>\n⚠️ No member found",
            "<#nina>\n❌ <@nina>'s channel has no webhook",
            "<#bia>\n⚠️ <@bia> already has a macro channel, <#bia-old>",
            "<#leo> will be linked to <@leo>\n✅ Ready",
            "<#ana>\n🔗 Already linked to <@ana>",
        ].join("\n"),
    );
    expect(labels(fake.lastPayload())).toEqual([
        "Make new ones",
        "Choose member",
        "Create webhook",
        "Move to here",
        "Change",
        "Link 1 ready",
        "Back",
    ]);
});

test("link-category: nothing is linked before the button, and then only what is ready", async () => {
    const { requests, click, now } = await openCategory([
        channel("x", { suggestedMemberId: null }),
        channel("nina", { webhooks: [], webhookId: null }),
        channel("bia"),
        channel("leo"),
    ]);
    await click("keep");
    await click("row:1"); // nina: Create webhook
    expect(now()).toContain("✅ Ready, I'll DM them the new webhook");
    await click("row:1");
    await click("dm");
    await click("toList");
    expect(now()).toContain("✅ Ready, I won't DM them the new webhook");
    await click("row:2"); // bia: Move to here
    await click("move:old", ["nothing"]);
    await click("move");
    expect(now()).toContain("✅ Ready, moves from <#bia-old>");
    expect(requests).toEqual([]);

    await click("link");
    expect(requests).toEqual([
        { channelId: "nina", memberId: "nina", webhook: { use: "new", dm: false }, move: null },
        { channelId: "bia", memberId: "bia", webhook: { use: "moved" }, move: "nothing" },
        { channelId: "leo", memberId: "leo", webhook: { use: "existing", id: "w-leo", url: null }, move: null },
    ]);
    expect(now()).toBe(
        [
            "### ✅ Linked 3 channels\nKeep the other bot in the server. If it leaves, Discord deletes the webhooks it made and these macros stop.",
            "**New webhook not sent**\n<@nina> can get it with `/webhook`.",
            "**Not linked**\n<#x>",
        ].join("\n"),
    );
});

test("link-category: Back from a confirmed move keeps it, and Don't move them takes it back", async () => {
    const { click, now, fake } = await openCategory([channel("bia")]);
    await click("row:0");
    expect(labels(fake.lastPayload())).toEqual(["Turn off", "Move to here", "Choose another member", "Back"].filter((l) => l !== ""));
    await click("move");
    await click("row:0");
    await click("toList");
    expect(now()).toContain("✅ Ready, moves from <#bia-old>");
    await click("row:0");
    await click("dontMove");
    expect(now()).toContain("⚠️ <@bia> already has a macro channel");
});

test("link-category: a skipped channel comes back with its member", async () => {
    const { click, now, fake } = await openCategory([channel("leo")]);
    await click("row:0");
    await click("skip");
    expect(now()).toContain("➖ Won't be linked");
    expect(comp(fake.lastPayload(), "link")?.disabled).toBe(true);
    await click("row:0");
    await click("unskip");
    expect(now()).toContain("✅ Ready");
});

test("link-category: one member can't take two channels", async () => {
    const { requests, click, now } = await openCategory([
        channel("a", { suggestedMemberId: "leo" }),
        channel("b", { suggestedMemberId: "leo" }),
    ]);
    expect(now()).toContain("⚠️ <@leo> is also on <#a>");
    expect(now()).toContain("⚠️ <@leo> is also on <#b>");
    expect(now()).not.toContain("Ready");
    await click("row:1");
    await click("member", ["gui"]);
    await click("link");
    expect(requests.map((r) => [r.channelId, r.memberId])).toEqual([
        ["a", "leo"],
        ["b", "gui"],
    ]);
});

test("link-category: a bot is refused, and choosing several webhooks is possible", async () => {
    const { fake, click, now, requests } = await openCategory([channel("leo", { webhooks: [hook("w1"), hook("w2")], webhookId: null })]);
    expect(now()).toContain("✅ Ready, I'll DM them the new webhook");
    await click("keep");
    expect(now()).toContain("⚠️ <@leo>'s channel has 2 webhooks");
    await click("row:0");
    await click("member", ["robot"]);
    expect(fake.notifies.at(-1)?.content).toBe("A bot can't have a macro channel.");
    await click("webhook", ["w2"]);
    await click("link");
    expect(requests[0]?.webhook).toEqual({ use: "existing", id: "w2", url: null });
});

test("link-category: a channel the bot can't read isn't called ready, and can be checked again", async () => {
    let access = false;
    const scan = async () => [channel("leo", access ? {} : { missing: ["View Channel"], webhooks: [], webhookId: null })];
    const { click, now } = await openCategory([], { scan });
    expect(now()).toContain("❌ I need **View Channel** here");
    access = true;
    await click("row:0");
    expect(now()).toContain("✅ Ready");
});

test("link-category: one failure doesn't stop the others", async () => {
    const link = async (r: LinkRequest) => {
        if (r.channelId === "a") throw new BiomeHuntError("Taken.");
        return linked(r);
    };
    const { click, now } = await openCategory([channel("a"), channel("b")], { link });
    await click("link");
    expect(now()).toContain("### ✅ Linked 1 channel\n");
    expect(now()).toContain("**Failed**\n<#a> Taken.");
});

test("link-category: a full category fits Discord's limits, on every page and at the end", async () => {
    const id = (i: number) => `1${String(i).padStart(18, "0")}`;
    const link = async () => {
        throw new BiomeHuntError(`I need **View Channel** and **Manage Webhooks** in <#${id(1)}>.`);
    };
    const many = Array.from({ length: 50 }, (_, i) => channel(id(i)));
    const { fake, click, now } = await openCategory(many, { link });
    const check = () => {
        expect(flatten(fake.lastPayload()).length).toBeLessThanOrEqual(40);
        expect(now().length).toBeLessThan(4000);
    };
    check();
    await click("last");
    check();
    await click("link");
    check();
    expect(now()).toContain("### ❌ No channel was linked");
});

test("link-category: private webhook links are split over Discord's message limit", async () => {
    const url = `https://discord.com/api/webhooks/${"1".repeat(19)}/${"x".repeat(68)}`;
    const link = async (r: LinkRequest): Promise<LinkResult> => ({ ...linked(r), webhook: "notSent", url });
    const { fake, click } = await openCategory(
        Array.from({ length: 25 }, (_, i) => channel(`1${String(i).padStart(18, "0")}`)),
        { link },
    );
    await click("link");
    await click("show");
    // The first one says that it takes a while.
    expect(fake.notifies.length).toBe(4);
    for (const n of fake.notifies) expect(n.content.length).toBeLessThanOrEqual(2000);
});

test("link-category: opened from the settings it goes back there", async () => {
    const { fake, click } = await openCategory([channel("leo")], {}, "Back to settings");
    await click("toCategory");
    expect(labels(fake.lastPayload())).toEqual(["Back to settings"]);
});

test("link-category: makes a new webhook for everyone by default, with or without one there", async () => {
    const { requests, click, now } = await openCategory([channel("leo"), channel("nina", { webhooks: [], webhookId: null })]);
    expect(now()).toContain("**New webhooks**\nEach member gets one to paste in their macro.");
    await click("link");
    expect(requests.map((r) => r.webhook)).toEqual([
        { use: "new", dm: true },
        { use: "new", dm: true },
    ]);
    expect(now()).toContain("Their finds count here once they paste the new webhook in their macro.");
});

test("link-category: replaces the other bot's webhooks of linked channels, after a confirm", async () => {
    const replaced: string[] = [];
    const replace = async (memberId: string, channelId: string): Promise<LinkResult> => {
        replaced.push(channelId);
        if (channelId === "bad") throw new BiomeHuntError("No room.");
        const sent = channelId !== "closed";
        const base = { channelId, memberId, foreign: false, oldFailed: null, noAccess: false };
        return { ...base, webhook: sent ? "sent" : "dmFailed", url: sent ? null : "https://hook/closed" };
    };
    const { fake, click, now } = await openCategory(
        [
            channel("ana", { linkedTo: "ana", linkedForeign: true }),
            channel("closed", { linkedTo: "rafa", linkedForeign: true }),
            channel("bad", { linkedTo: "gui", linkedForeign: true }),
            channel("fine", { linkedTo: "bia" }),
        ],
        { replace },
    );
    expect(now()).toContain("🔗 Linked to <@ana>, still on the other bot's webhook");
    expect(now()).toContain("🔗 Already linked to <@bia>");
    expect(labels(fake.lastPayload())).toContain("Replace 3 webhooks");
    await click("replace");
    expect(replaced).toEqual([]);
    await click("doReplace");
    expect(replaced).toEqual(["ana", "closed", "bad"]);
    expect(now()).toBe(
        [
            "### ✅ Made 2 new webhooks\n<@ana> got them by DM. Once every member pastes the new one, the other bot can leave the server.",
            "**New webhook not sent**\n<@rafa> can get it with `/webhook`.",
            "**Failed**\n<#bad> No room.",
        ].join("\n"),
    );
    await click("show");
    expect(fake.notifies.at(-1)?.content).toContain("https://hook/closed");
});
