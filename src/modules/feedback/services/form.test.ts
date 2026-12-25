import { expect, test } from "bun:test";
import { Client, ModalBuilder, ModalSubmitInteraction } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { dispatchComponent, dispatchModal } from "@/core/component/component-router";
import { memberComponent } from "../components/member.component";
import { fakeDiscord, fakeRepo, thread } from "../feedback.test-utils";
import { feedbackService } from "./feedback.service";
import { doneForm, feedbackForm, readForm, replyForm } from "./form";

/** A submit as Discord sends it from a DM. */
function submitted(customId: string, components: object[], attachments?: object) {
    const data = { custom_id: customId, components, ...(attachments ? { resolved: { attachments } } : {}) };
    const user = { id: "u1", username: "joao", discriminator: "0", avatar: null };
    const raw = { id: "1", application_id: "2", type: 5, token: "t", version: 1, channel_id: "3", user, data, entitlements: [] };
    const Submit = ModalSubmitInteraction as unknown as new (client: Client, raw: object) => ModalSubmitInteraction;
    return new Submit(new Client({ intents: [] }), { ...raw, app_permissions: "0", authorizing_integration_owners: {} });
}
const label = (component: object) => ({ type: 18, id: 1, component });
const typed = (value: string) => label({ type: 4, id: 2, custom_id: "text", value });
const picked = label({ type: 3, id: 3, custom_id: "type", values: ["Idea"] });
const uploaded = (...values: string[]) => label({ type: 19, id: 4, custom_id: "images", values });
const FILE = { id: "9", filename: "a.png", size: 5, url: "https://cdn.test/a.png", proxy_url: "https://cdn.test/a.png" };

test("every form is one Discord accepts", () => {
    const forms = [
        feedbackForm(),
        feedbackForm("abcd1234"),
        replyForm("feedback:owner:reply:12", `Reply to ${"x".repeat(60)}`),
        doneForm("a:b"),
    ];
    for (const form of forms) expect(() => new ModalBuilder(form as never).toJSON()).not.toThrow();
});

test("a real submit is read, with and without files", () => {
    const client = { guilds: { cache: new Map() } } as unknown as BotClient;
    const withFile = readForm(submitted("x", [{ type: 10, id: 9 }, picked, typed(" hi "), uploaded("9")], { "9": FILE }), client, null);
    expect(withFile).toMatchObject({ type: "Idea", content: "hi", guildId: null, guildName: null, username: "joao" });
    expect(withFile.uploads).toMatchObject([{ url: FILE.url, size: 5 }]);
    expect(readForm(submitted("x", [picked, typed("hi"), uploaded()]), client, null).uploads).toEqual([]);
    expect(readForm(submitted("x", [typed("hi"), uploaded()]), client, "abcd1234")).toMatchObject({ type: "Bug", errorId: "abcd1234" });
});

test("Reply works in a DM, from the click to the card", async () => {
    const discord = fakeDiscord();
    const { deps, repo, state } = fakeRepo(thread());
    const component = memberComponent({
        service: () => feedbackService(discord.client, deps),
        repo: { getThread: repo.getThread, sendRefusal: async () => null },
        isOn: () => true,
    });
    Object.assign(discord.client, { cogs: new Map([["feedback", { name: "feedback", components: [component] }]]) });
    const id = "feedback:member:answer:12";
    const shown: unknown[] = [];
    const click = {
        customId: id,
        user: { id: "u1", username: "joao" },
        guildId: null,
        isButton: () => true,
        showModal: async (m: unknown) => void shown.push(m),
    };
    expect(await dispatchComponent(discord.client, click as never)).toBe(true);
    expect(shown).toMatchObject([{ custom_id: id }]);

    const submit = submitted(id, [typed("it was on mobile")]);
    const answers: unknown[] = [];
    Object.assign(submit, { deferReply: async () => {}, editReply: async (p: unknown) => void answers.push(p) });
    expect(await dispatchModal(discord.client, submit)).toBe(true);
    expect(JSON.stringify(answers)).toContain("Your reply was sent.");
    expect(state.messages).toMatchObject([{ kind: "member", content: "it was on mobile" }]);
});
