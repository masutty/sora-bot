import { expect, test } from "bun:test";
import { type Guild, type MessageCreateOptions, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { adminChannelProblem, type LinkDeps, type LinkRequest, linkChannel, replaceWebhook } from "./channel-link.service";

const discordError = (code: number | string) => Object.assign(new Error("failed"), { code });

function setup(over: Partial<LinkDeps> = {}, hasOld = false) {
    const calls: string[] = [];
    const rec =
        (name: string) =>
        async (...args: unknown[]) =>
            void calls.push([name, ...args].join(" "));
    const deps: LinkDeps = {
        server: { id: "g", name: "Sol_Hunters" },
        channelProblem: () => null,
        adminProblem: async () => null,
        ensureUser: async () => ({ id: 1, discord_user_id: "m" }) as never,
        currentLink: async () => (hasOld ? { channelId: "old", webhookId: "ow", encryptedUrl: "enc:ow-url" } : null),
        createWebhook: async (channelId) => {
            calls.push(`create ${channelId}`);
            return { id: "nw", url: "nw-url" };
        },
        moveWebhook: rec("moveWebhook"),
        deleteWebhook: rec("deleteWebhook"),
        save: async (...args) => void calls.push(`save ${args.join(" ")}`),
        saveWebhook: async (userId, old, webhookId, url) => {
            calls.push(`saveWebhook ${userId} ${old.channelId}/${old.webhookId} ${webhookId} ${url}`);
            return true;
        },
        giveAccess: async () => true,
        track: (...args) => void calls.push(`track ${args.join(" ")}`),
        encrypt: (text) => `enc:${text}`,
        dm: async (memberId, message) => void calls.push(`dm ${memberId} ${JSON.stringify(message).includes("nw-url")}`),
        postMoved: rec("postMoved"),
        deleteChannel: rec("deleteChannel"),
        log: async () => {},
        ...over,
    };
    const link = (request: Partial<LinkRequest>) =>
        linkChannel({ channelId: "new", memberId: "m", webhook: { use: "existing", id: "w", url: null }, move: null, ...request }, deps);
    return { link, calls, deps };
}

test("a channel is linked with the webhook it has, and nothing in Discord changes", async () => {
    const { link, calls } = setup();
    expect(await link({})).toEqual({
        channelId: "new",
        memberId: "m",
        foreign: true,
        webhook: "same",
        url: null,
        oldFailed: null,
        noAccess: false,
    });
    // The URL of another bot's webhook is unknown.
    expect(calls).toEqual(["save 1 new w ", "track 1 new w"]);
    const known = setup();
    expect((await known.link({ webhook: { use: "existing", id: "w", url: "w-url" } })).foreign).toBe(false);
    expect(known.calls[0]).toBe("save 1 new w enc:w-url");
});

test("a new webhook goes by DM, and its URL comes back whenever the member didn't get it", async () => {
    const sent = setup();
    expect(await sent.link({ webhook: { use: "new", dm: true } })).toMatchObject({ webhook: "sent", url: null });
    expect(sent.calls).toEqual(["create new", "save 1 new nw enc:nw-url", "track 1 new nw", "dm m true"]);
    const quiet = setup();
    expect(await quiet.link({ webhook: { use: "new", dm: false } })).toMatchObject({ webhook: "notSent", url: "nw-url" });
    expect(quiet.calls.some((c) => c.startsWith("dm"))).toBe(false);
    const closed = setup({ dm: () => Promise.reject(discordError(50007)) });
    expect(await closed.link({ webhook: { use: "new", dm: true } })).toMatchObject({ webhook: "dmFailed", url: "nw-url" });
});

test("moving a member keeps their webhook, and touches the old channel only after saving", async () => {
    const { link, calls } = setup({}, true);
    await link({ webhook: { use: "moved" }, move: "delete" });
    expect(calls).toEqual(["moveWebhook ow new", "save 1 new ow enc:ow-url", "track 1 new ow", "deleteChannel old"]);
    const message = setup({}, true);
    await message.link({ webhook: { use: "new", dm: false }, move: "message" });
    expect(message.calls.at(-1)).toBe("postMoved old m new false");
    const nothing = setup({}, true);
    await nothing.link({ webhook: { use: "moved" }, move: "nothing" });
    expect(nothing.calls.at(-1)).toBe("track 1 new ow");
});

test("a member with a macro channel isn't moved unless the admin agreed", async () => {
    const { link, calls } = setup({}, true);
    await expect(link({})).rejects.toThrow("already has a macro channel, <#old>");
    expect(calls).toEqual([]);
});

test("when saving fails the webhook goes back and the old channel stays", async () => {
    const save = () => Promise.reject(discordError("23505"));
    const moved = setup({ save }, true);
    await expect(moved.link({ webhook: { use: "moved" }, move: "delete" })).rejects.toThrow("was just linked to another member");
    expect(moved.calls).toEqual(["moveWebhook ow new", "moveWebhook ow old"]);
    const created = setup({ save });
    await expect(created.link({ webhook: { use: "new", dm: true } })).rejects.toThrow();
    expect(created.calls).toEqual(["create new", "deleteWebhook nw"]);
});

test("a webhook Discord won't move leaves everything as it was, with a reason the admin can act on", async () => {
    const { link, calls } = setup({ moveWebhook: () => Promise.reject(discordError(50013)) }, true);
    await expect(link({ webhook: { use: "moved" }, move: "delete" })).rejects.toThrow("**Manage Webhooks** in <#old> and <#new>");
    expect(calls).toEqual([]);
});

test("a problem in the old channel doesn't undo the link", async () => {
    const { link, calls } = setup({ deleteChannel: () => Promise.reject(discordError(50013)) }, true);
    expect((await link({ webhook: { use: "moved" }, move: "delete" })).oldFailed).toEqual({ channelId: "old", action: "delete" });
    expect(calls).toContain("track 1 new ow");
});

test("the member gets access to the channel, and the admin is told when that isn't possible", async () => {
    const asked: string[] = [];
    const giveAccess = async (memberId: string, channelId: string) => {
        asked.push(`${memberId} ${channelId}`);
        return false;
    };
    const { link, calls } = setup({ giveAccess });
    expect((await link({})).noAccess).toBe(true);
    expect(asked).toEqual(["m new"]);
    expect(calls).toContain("track 1 new w");
});

test("a channel that can't be linked is refused before anything happens", async () => {
    const { link, calls } = setup({ channelProblem: () => "Nope." });
    await expect(link({ webhook: { use: "new", dm: true } })).rejects.toThrow("Nope.");
    expect(calls).toEqual([]);
});

test("a channel its admin may not manage is refused before anything happens", async () => {
    const { link, calls } = setup({ adminProblem: async () => "Not yours." });
    await expect(link({ webhook: { use: "new", dm: true } })).rejects.toThrow("Not yours.");
    expect(calls).toEqual([]);
});

test("linking needs View Channel and Manage Channels in that channel", async () => {
    const { ViewChannel, ManageChannels, Administrator } = PermissionFlagsBits;
    const check = (bits: bigint[], inServer = true) => {
        const channel = { permissionsFor: () => new PermissionsBitField(bits) };
        const members = { fetch: async () => (inServer ? {} : Promise.reject(new Error("Unknown Member"))) };
        return adminChannelProblem({ channels: { cache: new Map([["c", channel]]) }, members } as unknown as Guild, "a", "c");
    };
    expect(await check([ViewChannel, ManageChannels])).toBeNull();
    expect(await check([Administrator])).toBeNull();
    expect(await check([ViewChannel])).toContain("**Manage Channels**");
    expect(await check([ManageChannels])).toContain("**View Channel**");
    expect(await check([Administrator], false)).not.toBeNull();
});

test("another bot's webhook is replaced in the same channel, and left where it is", async () => {
    const { deps, calls } = setup({}, true);
    expect(await replaceWebhook("m", "old", deps)).toMatchObject({ foreign: false, webhook: "sent", url: null });
    expect(calls).toEqual(["create old", "saveWebhook 1 old/ow nw enc:nw-url", "track 1 old nw", "dm m true"]);
});

test("replacing a webhook leaves nothing behind when it fails, or when the member was moved meanwhile", async () => {
    const failed = setup({ saveWebhook: () => Promise.reject(new Error("db down")) }, true);
    await expect(replaceWebhook("m", "old", failed.deps)).rejects.toThrow("db down");
    expect(failed.calls).toEqual(["create old", "deleteWebhook nw"]);
    const raced = setup({ saveWebhook: async () => false }, true);
    await expect(replaceWebhook("m", "old", raced.deps)).rejects.toThrow("no longer <@m>'s macro channel");
    expect(raced.calls).toEqual(["create old", "deleteWebhook nw"]);
    const moved = setup({}, true);
    await expect(replaceWebhook("m", "other", moved.deps)).rejects.toThrow("no longer <@m>'s macro channel");
    expect(moved.calls).toEqual([]);
});

test("the DM says who did what, since the member didn't ask for it", async () => {
    const texts: string[] = [];
    const buttons: unknown[] = [];
    const dm = async (_id: string, message: MessageCreateOptions) => {
        const { embeds, components } = JSON.parse(JSON.stringify(message));
        texts.push(embeds[0].description.split("\n").slice(0, 2).join("\n"));
        buttons.push(
            components[0].components.map((b: { label: string; url?: string; custom_id?: string }) => [b.label, b.url ?? b.custom_id]),
        );
    };
    const fresh = { use: "new", dm: true } as const;
    await setup({ dm }).link({ webhook: fresh });
    await setup({ dm }, true).link({ webhook: fresh, move: "nothing" });
    await replaceWebhook("m", "old", setup({ dm }, true).deps);
    expect(texts).toEqual([
        "**You got a macro channel**\nA staff member made <#new> your macro channel.",
        "**Your macro channel changed**\nA staff member moved you to <#new>. Your old webhook is not valid anymore.",
        "**You got a new webhook**\nA staff member made a new webhook for <#old>. Your old webhook is not valid anymore.",
    ]);
    // Regenerate carries the member, so it still works from an old DM.
    expect(buttons[0]).toEqual([
        ["From Sol_Hunters", "https://discord.com/channels/g"],
        ["Regenerate", "biomehunt:webhook:1:ask"],
    ]);
});
