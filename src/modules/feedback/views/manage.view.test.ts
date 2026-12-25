import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import { fakeDiscord, fakeRepo, labels, message, row, textOf, thread } from "../feedback.test-utils";
import { feedbackService } from "../services/feedback.service";
import { settings } from "../settings";
import type { ListFilter } from "../types";
import { manageView } from "./manage.view";

function open(input: { id?: number } = {}) {
    const discord = fakeDiscord();
    const { deps, repo, state } = fakeRepo(thread({}, [message("member", "still broken")]));
    const asked: unknown[] = [];
    const view = manageView(discord.client, {
        service: feedbackService(discord.client, deps),
        repo: {
            getThread: repo.getThread,
            countFeedback: async () => ({ you: 7, them: 1, done: 0, all: 8 }),
            listFeedback: async (filter: ListFilter, type, page) => {
                asked.push([filter, type, page]);
                return filter === "done" ? [] : [row(), row({ id: 13 })];
            },
        },
    });
    const fake = createFakeViewTransport();
    void fake.run(view, input, "owner");
    return { fake, asked, state, ...discord };
}

test("the list filters, turns pages and opens a feedback", async () => {
    const { fake, asked } = open();
    await fake.flush();
    expect(textOf(fake.lastPayload())).toContain("**🐛 Bug #12** <@u1>\nit broke");
    await fake.emit(fake.click("next", "owner"));
    await fake.emit(fake.click("show0", "owner"));
    expect(labels(fake.lastPayload())).toEqual(["Reply", "Done", "Block", "Back"]);
    await fake.emit(fake.click("back", "owner"));
    await fake.emit(fake.click("type", "owner", ["Bug"]));
    await fake.emit(fake.click("filter", "owner", ["done"]));
    expect(asked).toEqual([
        ["you", null, 0],
        ["you", null, 1],
        ["you", null, 1],
        ["you", "Bug", 0],
        ["done", "Bug", 0],
    ]);
    expect(textOf(fake.lastPayload())).toContain("Nothing here.");
});

test("a feedback that is gone says so and keeps the list", async () => {
    const { fake } = open();
    await fake.flush();
    await fake.emit(fake.click("show1", "owner"));
    expect(fake.notifies[0]?.content).toContain("doesn't exist");
    expect(labels(fake.lastPayload())).toContain("Open");
});

test("Reply waits long enough to write, and Done takes an optional message", async () => {
    const { fake, dms, state } = open({ id: 12 });
    await fake.flush();
    fake.modalResult = async () => ({ values: { text: "try again" }, ack: fake.modalSubmit("owner") });
    await fake.emit(fake.click("reply", "owner"));
    await fake.flush();
    expect(fake.modals[0]?.timeoutMs).toBe(settings.replyFormMs);
    expect(dms).toHaveLength(1);
    fake.modalResult = async () => null;
    await fake.emit(fake.click("done", "owner"));
    await fake.flush();
    expect(state.feedback.status).toBe("open");
    fake.modalResult = async () => ({ values: { text: "" }, ack: fake.modalSubmit("owner") });
    await fake.emit(fake.click("done", "owner"));
    await fake.flush();
    expect(dms).toHaveLength(1);
    expect(state.feedback.status).toBe("done");
    expect(labels(fake.lastPayload())).toEqual(["Reopen", "Block", "Back"]);
});
