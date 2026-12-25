import { expect, test } from "bun:test";
import type { WebhookDeps } from "../services/webhook.service";
import { webhookComponent } from "./webhook.component";

const deps = {
    getUserById: async () => ({ id: 1, guild_id: "g", discord_user_id: "me", webhook_regenerated_at: null }),
    getMacroChannelByUserId: async () => ({ channel_id: "c", webhook_id: "old", webhook_url: "enc" }),
    claimWebhookRegeneration: async () => ({ previous: null }),
    replaceMacroWebhook: async () => true,
    registerChannel: () => {},
    isMember: async () => true,
    webhookExists: async () => true,
    createWebhook: async () => ({ id: "new", url: "new-url" }),
    deleteWebhook: async () => true,
    encrypt: (text: string) => text,
} as unknown as WebhookDeps;

function click(inGuild: boolean, embeds: unknown[]) {
    const seen = { ask: "", answer: "", dm: "" };
    const put = (where: keyof typeof seen, payload: unknown) => {
        seen[where] = JSON.stringify(payload);
    };
    const message = { embeds, edit: async (payload: unknown) => put("dm", payload) };
    const interaction = {
        isButton: () => true,
        inGuild: () => inGuild,
        message: { id: "dm1" },
        user: { id: "me", createDM: async () => ({ messages: { fetch: async () => message } }) },
        client: { guilds: { cache: new Map([["g", { id: "g", name: "Server" }]]) } },
        reply: async (payload: unknown) => put("ask", payload),
        deferUpdate: async () => {},
        editReply: async (payload: unknown) => put("answer", payload),
    } as never;
    return { seen, run: (parts: string[]) => webhookComponent(deps).handle(interaction, parts, {} as never) };
}

test("regenerating from a DM puts the new webhook in that DM, in the kind of message it was", async () => {
    const embed = click(false, [{}]);
    await embed.run(["1", "ask"]);
    expect(embed.seen.ask).toContain("biomehunt:webhook:1:confirm:dm1");
    await embed.run(["1", "confirm", "dm1"]);
    expect(embed.seen.answer).toContain("new-url");
    expect(embed.seen.dm).toContain("new-url");
    expect(embed.seen.dm).toContain("From Server");

    const components = click(false, []);
    await components.run(["1", "confirm", "dm1"]);
    expect(components.seen.dm).toContain("### Your webhook");
});

test("in a server the message is only the member's own reply, so there is no DM to update", async () => {
    const t = click(true, []);
    await t.run(["1", "ask"]);
    expect(t.seen.ask).toContain('biomehunt:webhook:1:confirm"');
    await t.run(["1", "confirm"]);
    expect(t.seen.dm).toBe("");
});
