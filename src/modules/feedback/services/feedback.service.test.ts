import { expect, test } from "bun:test";
import { apiError, fakeDiscord, fakeRepo, labels, message, row, textOf, thread } from "../feedback.test-utils";
import type { NewFeedback } from "../types";
import { feedbackService } from "./feedback.service";
import { downloadImages } from "./images";
import { closeFeedback, sendReply } from "./owner-actions";

const setup = (start = thread(), fail = {}) => {
    const discord = fakeDiscord(fail);
    const { state, deps, repo } = fakeRepo(start);
    return { ...discord, state, repo, service: feedbackService(discord.client, deps) };
};
const input = {} as NewFeedback;
const upload = { url: "https://cdn.test/x", size: 1 };

test("a feedback is saved and posted with its images, which then live on the card only", async () => {
    const { service, state, messages } = setup();
    expect(await service.submit(input, [upload])).toEqual({ lostImages: false });
    expect(messages.get("m1")).toMatchObject({ files: [{ name: "screenshot1.png" }] });
    expect(state).toMatchObject({ images: [], feedback: { card_message_id: "m1", card_pending: null } });
    expect(await service.imageUrls(state.feedback)).toEqual(["https://cdn.test/a/screenshot1.png"]);
});

test("when the channel fails nothing is lost, and the retry posts it", async () => {
    const { service, state, fail, messages } = setup(thread(), { send: apiError(50001) });
    await service.submit(input, [upload]);
    expect(state).toMatchObject({ images: [{ name: "screenshot1.png" }], feedback: { card_pending: "post" } });
    delete (fail as { send?: Error }).send;
    await service.retryCards();
    expect(messages.get("m1")).toMatchObject({ files: [{ name: "screenshot1.png" }] });
    expect(state.feedback.card_pending).toBeNull();
});

test("images Discord refuses don't keep the text from arriving", async () => {
    const refused = setup(thread(), { files: Object.assign(apiError(50035), { status: 400 }) });
    await refused.service.submit(input, [upload]);
    expect(refused.messages.get("m1")).toMatchObject({ files: [] });
    expect(refused.state.feedback.card_pending).toBeNull();

    const outage = setup(thread(), { files: Object.assign(new Error("down"), { status: 503 }) });
    await outage.service.submit(input, [upload]);
    expect(outage.messages.size).toBe(0);
    expect(outage.state.images).toHaveLength(1);
});

test("a member's reply sends a new card with the images before it deletes the old one", async () => {
    const { service, log, messages } = setup();
    await service.submit(input, [upload]);
    await service.memberReply(12, "u1", "more details");
    expect(log).toEqual(["send m1", "send m2", "delete m1"]);
    expect(messages.get("m2")).toMatchObject({ files: [{ name: "screenshot1.png" }] });
    expect(textOf(messages.get("m2"))).toContain("> more details");
});

test("a new card gets every image, whatever their size limit together", async () => {
    const discord = fakeDiscord();
    const { deps } = fakeRepo(thread());
    const get = (async () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) as unknown as typeof fetch;
    const service = feedbackService(discord.client, { ...deps, download: (uploads) => downloadImages(uploads, get) });
    const uploads = [1, 2, 3].map(() => ({ ...upload, size: 8 }));
    await service.submit(input, uploads);
    await service.memberReply(12, "u1", "hi");
    expect(discord.messages.get("m2")).toMatchObject({
        files: [{ name: "screenshot1.png" }, { name: "screenshot2.png" }, { name: "screenshot3.png" }],
    });
});

test("the old card stays when its images can't be copied", async () => {
    const discord = fakeDiscord();
    const { deps, state } = fakeRepo(thread());
    await feedbackService(discord.client, deps).submit(input, [upload]);
    await feedbackService(discord.client, { ...deps, download: async () => [] }).memberReply(12, "u1", "hi");
    expect(discord.log).toEqual(["send m1"]);
    expect(state.feedback.card_pending).toBe("post");
});

test("a card deleted by hand is posted again", async () => {
    const { service, messages, log } = setup();
    await service.submit(input, []);
    messages.clear();
    await service.setStatus(12, "done", "owner");
    expect(log).toEqual(["send m1", "send m2"]);
});

test("replies at the same time never leave two cards", async () => {
    const { service, messages } = setup();
    await service.submit(input, []);
    await Promise.all([service.memberReply(12, "u1", "a"), service.memberReply(12, "u1", "b"), service.setStatus(12, "done", "o")]);
    expect(messages.size).toBe(1);
});

test("a card that was sent but not saved is taken back", async () => {
    const { service, repo, messages } = setup();
    repo.setCard = async () => {
        throw new Error("db down");
    };
    await service.submit(input, []);
    expect(messages.size).toBe(0);
});

test("only the newest DM keeps its buttons, and Done closes it", async () => {
    const { service, log, dms } = setup(thread({ card_pending: null }));
    await sendReply(service, 12, "u1", "owner", "first");
    await sendReply(service, 12, "u1", "owner", "second");
    expect(labels(dms[1])).toEqual(["Reply", "See conversation"]);
    await service.setStatus(12, "done", "owner");
    await service.setStatus(12, "open", "owner");
    expect(log.filter((l) => l.startsWith("edit-dm"))).toEqual([
        "edit-dm d1 []",
        "edit-dm d2 [(Closed),See conversation]",
        "edit-dm d2 [Reply,See conversation]",
    ]);
});

test("Done with a message sends it already closed; without one there is no DM", async () => {
    const withText = setup();
    expect(await closeFeedback(withText.service, 12, "u1", "owner", "Fixed!")).toBeNull();
    expect(labels(withText.dms[0])).toEqual(["(Closed)", "See conversation"]);
    expect(withText.state.messages.map((m) => m.kind)).toEqual(["owner", "done"]);

    const silent = setup();
    expect(await closeFeedback(silent.service, 12, "u1", "owner", "")).toBeNull();
    expect(silent.dms).toEqual([]);
    expect(silent.state.feedback.status).toBe("done");
});

test("closed DMs: a reply is not recorded, Done still closes, and the owner gets the text back", async () => {
    for (const code of [50007, 50278]) {
        const { service, state } = setup(thread(), { dm: apiError(code) });
        expect(await sendReply(service, 12, "u1", "owner", "hello")).toBe("<@u1>'s DMs are closed, so your reply wasn't sent.\n> hello");
        expect(state.messages).toEqual([]);
        expect(await closeFeedback(service, 12, "u1", "owner", "bye")).toStartWith("Set to done, but");
        expect(state.feedback.status).toBe("done");
    }
});

test("a reply form left open while it was closed sends nothing", async () => {
    const { service, dms } = setup(thread({ status: "done" }));
    expect(await sendReply(service, 12, "u1", "owner", "late")).toContain("already done");
    expect(await closeFeedback(service, 12, "u1", "owner", "late")).toContain("already done");
    expect(dms).toEqual([]);
});

test("nothing is sent for a feedback that doesn't exist", async () => {
    const { service, log } = setup();
    expect(await service.ownerReply(99, "owner", "x")).toBe("gone");
    expect(await service.setBlocked(99, true, "owner")).toBeNull();
    expect(log).toEqual([]);
});

test("the DM quotes what the member said before that reply", async () => {
    const { service, dms } = setup(thread({}, [message("member", "old"), message("owner", "?"), message("member", "newest")]));
    await sendReply(service, 12, "u1", "owner", "ok");
    expect(textOf(dms[0])).toContain("> newest");
    expect(row().content).toBe("it broke");
});

test("with nowhere to go a feedback waits, and is posted once there is a place", async () => {
    const discord = fakeDiscord();
    const { deps, state } = fakeRepo(thread());
    let to: { kind: "dm"; userId: string } | null = null;
    const service = feedbackService(discord.client, { ...deps, target: () => to });
    await service.submit(input, [upload]);
    await service.retryCards();
    expect(discord.messages.size).toBe(0);
    expect(state).toMatchObject({ images: [{ name: "screenshot1.png" }], feedback: { card_pending: "post" } });
    to = { kind: "dm", userId: "owner" };
    await service.retryCards();
    expect(discord.messages.size).toBe(1);
    expect(state.feedback).toMatchObject({ card_channel_id: "dm-owner", card_pending: null });
});

test("a card moves to the new place on its next change", async () => {
    const discord = fakeDiscord();
    const { deps, state } = fakeRepo(thread());
    await feedbackService(discord.client, deps).submit(input, []);
    const service = feedbackService(discord.client, { ...deps, target: () => ({ kind: "dm", userId: "owner" }) });
    await service.setStatus(12, "done", "owner");
    expect(discord.log).toEqual(["send m1", "send m2", "delete m1"]);
    expect(state.feedback.card_channel_id).toBe("dm-owner");
});
