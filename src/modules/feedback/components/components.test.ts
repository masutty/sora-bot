import { expect, test } from "bun:test";
import { fakeDiscord, fakeRepo, textOf, thread } from "../feedback.test-utils";
import type { SendRefusal } from "../repository/feedback.repository";
import { feedbackService } from "../services/feedback.service";
import type { Thread } from "../types";
import { memberComponent } from "./member.component";
import { ownerComponent } from "./owner.component";

function interaction(customId: string, userId: string, fields: Record<string, string> = {}) {
    const calls: string[] = [];
    let shown = "";
    const record = (name: string) => async (payload?: unknown) => {
        calls.push(name);
        const p = payload as { custom_id?: string; components?: unknown[] } | undefined;
        if (name === "showModal") shown = p?.custom_id ?? "";
        else if (p?.components) shown = textOf(p);
    };
    const fake = {
        customId,
        user: { id: userId, username: "joao" },
        guildId: null,
        isButton: () => true,
        fields: {
            getTextInputValue: () => fields.text ?? "",
            getStringSelectValues: () => [fields.type ?? "Bug"],
            getUploadedFiles: () => null,
        },
        ...Object.fromEntries(["reply", "showModal", "deferReply", "deferUpdate", "editReply", "followUp"].map((n) => [n, record(n)])),
    };
    return { fake: fake as never, calls, shown: () => shown };
}

function setup(start: Thread = thread(), refusal: SendRefusal | null = null, on = true) {
    const discord = fakeDiscord();
    const { deps, repo, state } = fakeRepo(start);
    const service = () => feedbackService(discord.client, deps);
    const owner = ownerComponent({ service, getThread: repo.getThread, ownerIds: ["owner"] });
    const member = memberComponent({ service, repo: { getThread: repo.getThread, sendRefusal: async () => refusal }, isOn: () => on });
    const run = async (who: string, id: string, modal = false, fields = {}) => {
        const [, side, ...parts] = id.split(":");
        const i = interaction(id, who, fields);
        const component = side === "owner" ? owner : member;
        await (modal ? component.handleModal?.(i.fake, parts, discord.client) : component.handle(i.fake, parts, discord.client));
        return { calls: i.calls, shown: i.shown() };
    };
    return { run, state, ...discord };
}

test("only a bot owner uses a card, by click and by form", async () => {
    const { run, state, dms } = setup();
    for (const action of ["reply", "done", "open", "block", "unblock", "see"]) {
        const { calls, shown } = await run("u1", `feedback:owner:${action}:12`);
        expect(calls).toEqual(["reply"]);
        expect(shown).toContain("Only the bot owner");
    }
    for (const action of ["reply", "done"]) await run("u1", `feedback:owner:${action}:12`, true, { text: "x" });
    expect(dms).toEqual([]);
    expect(state.feedback).toMatchObject({ status: "open", blocked: false });
});

test("Reply and Done open a form, and Done works without a message", async () => {
    const { run, state, dms } = setup();
    expect(await run("owner", "feedback:owner:reply:12")).toEqual({ calls: ["showModal"], shown: "feedback:owner:reply:12" });
    expect(await run("owner", "feedback:owner:done:12")).toEqual({ calls: ["showModal"], shown: "feedback:owner:done:12" });
    expect((await run("owner", "feedback:owner:reply:12", true, { text: "  " })).shown).toContain("Write a message first.");
    expect((await run("owner", "feedback:owner:done:12", true)).calls).toEqual(["deferUpdate"]);
    expect(dms).toEqual([]);
    expect(state.feedback.status).toBe("done");
});

test("nobody reads or answers someone else's feedback", async () => {
    const { run, state } = setup();
    for (const action of ["answer", "conv"]) expect((await run("u2", `feedback:member:${action}:12`)).shown).toContain("doesn't exist");
    for (const bad of ["abc", "99999999999", "13"]) expect((await run("u1", `feedback:member:conv:${bad}`)).calls).toEqual(["reply"]);
    expect(state.messages).toEqual([]);
});

test("a blocked member and a closed conversation get no form", async () => {
    expect((await setup(thread({ blocked: true })).run("u1", "feedback:member:answer:12")).shown).toContain("can't send feedback");
    expect((await setup(thread({ status: "done" })).run("u1", "feedback:member:answer:12")).shown).toContain("closed");
    expect((await setup(thread(), { kind: "blocked" }).run("u1", "feedback:member:new")).shown).toContain("can't send feedback");
    const wait = await setup(thread(), { kind: "wait", until: new Date(5000) }).run("u1", "feedback:member:new");
    expect(wait.shown).toContain("You can send more <t:5:R>.");
});

test("only who got the error reports it, and a made up Error ID is dropped", async () => {
    const { run } = setup();
    expect((await run("u2", "feedback:member:report:abcd1234:u1")).calls).toEqual(["reply"]);
    expect((await run("u1", "feedback:member:report:abcd1234:u1")).shown).toBe("feedback:member:report:abcd1234");
    expect((await run("u1", "feedback:member:report:**bad**:u1")).shown).toBe("feedback:member:new");
});

test("sending answers privately and refuses blank text", async () => {
    const { run, messages } = setup();
    expect((await run("u1", "feedback:member:new", true, { text: "\u200b" })).shown).toContain("Write a message first.");
    expect(messages.size).toBe(0);
    const sent = await run("u1", "feedback:member:new", true, { text: "hello" });
    expect(sent.calls).toEqual(["deferReply", "editReply"]);
    expect(sent.shown).toContain("Sent! If we reply, you'll get a DM.");
    expect(messages.size).toBe(1);
});

test("off stops new feedback with an answer, but not a conversation that already started", async () => {
    const { run, messages } = setup(thread(), null, false);
    expect((await run("u1", "feedback:member:new")).shown).toContain("isn't available");
    expect((await run("u1", "feedback:member:new", true, { text: "keep me" })).shown).toContain("> keep me");
    expect(messages.size).toBe(0);
    expect((await run("u1", "feedback:member:answer:12", true, { text: "still here" })).shown).toContain("Your reply was sent.");
});

test("a failure while sending gives the text back", async () => {
    const discord = fakeDiscord();
    const { deps, repo } = fakeRepo(thread());
    repo.createFeedback = async () => {
        throw new Error("db down");
    };
    const component = memberComponent({ service: () => feedbackService(discord.client, deps), isOn: () => true });
    const i = interaction("feedback:member:new", "u1", { text: "a long report" });
    await expect(component.handleModal?.(i.fake, ["new"], discord.client)).rejects.toThrow("db down");
    expect(i.shown()).toContain("> a long report");
});
