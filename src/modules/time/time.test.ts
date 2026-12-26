import { afterEach, expect, test } from "bun:test";
import type { Client } from "discord.js";
import { createFakeViewTransport, UserFacingError } from "@/define";
import { flatten, labels, textOf } from "@/modules/feedback/feedback.test-utils";
import { timeComponent } from "./components/time.component";
import { DEFAULTS } from "./repository/preferences.repository";
import { createDelivery } from "./services/delivery";
import { checkDm } from "./services/dm-check";
import { holdRequest, type RequestDeps, readRequest, takeRequest } from "./services/requests";
import type { Preferences, ReminderRow } from "./types";
import { confirmation, listDoor, reminderCard, snoozed, timeMessage } from "./views/reminder.messages";
import { remindersView } from "./views/reminders.view";
import { timeView } from "./views/time.view";

const NOW = Date.UTC(2026, 11, 26);
const SECRET = "my secret surprise";
const reminder = (over: Partial<ReminderRow> = {}): ReminderRow => ({
    id: 1,
    user_id: "ana",
    content: SECRET,
    link: "https://discord.com/channels/1/2/3",
    remind_at: new Date(NOW),
    created_at: new Date(NOW - 3_600_000),
    attempts: 1,
    ...over,
});
const apiError = (code: number) => Object.assign(new Error(`discord ${code}`), { code });

/** Rows with the same owner rule as the SQL. */
function store(rows: ReminderRow[]) {
    return {
        rows,
        list: async (userId: string) => rows.filter((r) => r.user_id === userId),
        cancel: async (id: number, userId: string) => {
            const i = rows.findIndex((r) => r.id === id && r.user_id === userId);
            if (i >= 0) rows.splice(i, 1);
            return i >= 0;
        },
        snooze: async (id: number, userId: string) => rows.find((r) => r.id === id && r.user_id === userId) ?? ("gone" as const),
    };
}

function click(userId: string, text = "") {
    const calls: { name: string; payload: { flags?: number } }[] = [];
    const record = (name: string) => async (payload: never) => {
        calls.push({ name, payload });
        return { id: "m", flags: { has: () => true } };
    };
    const names = ["reply", "update", "deferReply", "editReply", "showModal"];
    const interaction = {
        user: { id: userId, username: userId },
        fields: { getTextInputValue: () => text },
        ...Object.fromEntries(names.map((n) => [n, record(n)])),
    };
    return { interaction: interaction as never, calls };
}

function component(rows: ReminderRow[], over = {}) {
    const db = store(rows);
    const saved: Preferences[] = [];
    const fake = createFakeViewTransport();
    const c = timeComponent({
        ...db,
        getPreferences: async () => saved.at(-1) ?? DEFAULTS,
        savePreferences: async (_id, prefs) => void saved.push(prefs),
        viewTransport: () => fake,
        ...over,
    });
    return { c, saved, rows: db.rows };
}

afterEach(() => void takeRequest("ana"));

test("nobody sees, cancels or snoozes someone else's reminder", async () => {
    const { c, rows } = component([reminder()]);
    for (const parts of [
        ["cancel", "1"],
        ["again", "1", "1h"],
        ["cancel", "abc"],
        ["cancel", "99"],
    ]) {
        const { interaction, calls } = click("eve");
        const failure = await Promise.resolve(c.handle(interaction, parts, {} as never)).catch((e) => e);
        expect(failure).toBeInstanceOf(UserFacingError);
        expect(failure.message).not.toContain(SECRET);
        expect(calls).toEqual([]);
    }
    expect(rows).toHaveLength(1);

    // "My reminders" on ana's public confirmation, clicked by eve: private, and eve's own.
    const { interaction, calls } = click("eve");
    void c.handle(interaction, ["list"], {} as never);
    await Bun.sleep(5);
    expect(calls.map((x) => x.name)).toEqual(["deferReply", "editReply"]);
    expect(calls[0]?.payload.flags).toBe(64);
    expect(textOf(calls[1]?.payload)).toContain("You have no reminders.");
    expect(JSON.stringify(flatten(calls[1]?.payload))).not.toContain(SECRET);
});

test("what a channel can see never has the text", () => {
    for (const payload of [confirmation(1, new Date(NOW)), listDoor(), timeMessage(NOW, ["R"])])
        expect(JSON.stringify(flatten(payload))).not.toContain(SECRET);
    expect(labels(confirmation(1, new Date(NOW)))).toEqual(["Cancel reminder", "My reminders"]);
});

test("the owner cancels and snoozes", async () => {
    const { c, rows } = component([reminder()]);
    const again = click("ana");
    await c.handle(again.interaction, ["again", "1", "1h"], {} as never);
    expect(again.calls[0]?.name).toBe("update");
    expect(textOf(again.calls[0]?.payload)).toContain("I'll remind you again");
    const cancel = click("ana");
    await c.handle(cancel.interaction, ["cancel", "1"], {} as never);
    expect(textOf(cancel.calls[0]?.payload)).toBe("Reminder cancelled.");
    expect(rows).toEqual([]);
});

test("the list has pages, and Cancel removes the one beside it", async () => {
    const db = store(Array.from({ length: 6 }, (_, i) => reminder({ id: i + 1, content: `item ${i + 1}` })));
    const fake = createFakeViewTransport();
    void fake.run(remindersView(db), { userId: "ana" }, "ana");
    await fake.flush();
    await fake.emit(fake.click("last", "ana"));
    expect(textOf(fake.lastPayload())).toContain("item 6");
    await fake.emit(fake.click("cancel0", "ana"));
    expect(db.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(textOf(fake.lastPayload())).toContain("item 1");
    await fake.emit(fake.click("cancel1", "ana"));
    expect(db.rows.map((r) => r.id)).toEqual([1, 3, 4, 5]);
});

test("one format is a code block, more are one line each", async () => {
    const saved: Preferences[] = [];
    const fake = createFakeViewTransport();
    void fake.run(
        timeView(
            async (_id, p) => void saved.push(p),
            () => NOW,
        ),
        { ms: 5000, prefs: DEFAULTS },
        "ana",
    );
    await fake.flush();
    expect(textOf(fake.lastPayload())).toBe("`<t:5:R>` <t:5:R>\n`<t:5:F>` <t:5:F>");
    await fake.emit(fake.click("prefs", "ana"));
    await fake.emit(fake.click("first", "ana", ["F"]));
    expect(saved.at(-1)?.formats).toEqual(["F", "R"]);
    await fake.emit(fake.click("formats", "ana", ["t", "F", "R"]));
    expect(saved.at(-1)?.formats).toEqual(["F", "R", "t"]);
    await fake.emit(fake.click("formats", "ana", ["t"]));
    await fake.emit(fake.click("order", "ana"));
    expect(saved.at(-1)).toEqual({ zone: null, dateOrder: "md", formats: ["t"] });
    await fake.emit(fake.click("back", "ana"));
    expect(textOf(fake.lastPayload())).toBe("<t:5:t>\n```\n<t:5:t>\n```");
});

const requestDeps = (over: Partial<RequestDeps> = {}) => {
    const added: unknown[] = [];
    const deps: RequestDeps = {
        now: () => NOW,
        getPreferences: async () => DEFAULTS,
        addReminder: async (r) => added.push(r),
        checkDm: async () => "open",
        ...over,
    };
    const ask = async (when: string, what = "") => {
        const read = await readRequest({ kind: "remind", when, what, link: null }, "ana", deps);
        return read === "zone" ? read : read({} as Client);
    };
    return { ask, added };
};

test("a reminder is only set when the DM works", async () => {
    for (const [access, text] of [
        ["closed", "Allow direct messages"],
        ["no-server", "share no server"],
    ] as const) {
        const { ask, added } = requestDeps({ checkDm: async () => access });
        await expect(ask("4h cake")).rejects.toThrow(text);
        expect(added).toEqual([]);
    }
    const { ask, added } = requestDeps();
    expect(await ask("4h take", "the cake")).toMatchObject({ kind: "remind", at: new Date(NOW + 14_400_000) });
    expect(added).toMatchObject([{ userId: "ana", content: "take the cake" }]);
});

test("what can't be set says why", async () => {
    const { ask } = requestDeps();
    await expect(ask("buy bread")).rejects.toThrow("couldn't find a time");
    await expect(ask("-2h cake")).rejects.toThrow("already passed");
    await expect(ask("400d cake")).rejects.toThrow("up to 1 year");
    await expect(ask("4h", "a".repeat(1001))).rejects.toThrow("too long");
    expect(await ask("tomorrow 11:00 dentist")).toBe("zone");
    await expect(requestDeps({ addReminder: async () => null }).ask("4h x")).rejects.toThrow("already have 25");
});

test("the DM check tells an open DM from the others, and never guesses", async () => {
    const client = (open?: Error, send?: Error) =>
        ({
            users: { createDM: async () => (open ? Promise.reject(open) : { id: "d" }) },
            rest: { post: async () => (send ? Promise.reject(send) : {}) },
        }) as unknown as Client;
    expect(await checkDm(client(undefined, apiError(50006)), "u")).toBe("open");
    expect(await checkDm(client(undefined, apiError(50007)), "u")).toBe("closed");
    expect(await checkDm(client(apiError(50007)), "u")).toBe("closed");
    expect(await checkDm(client(undefined, apiError(50278)), "u")).toBe("no-server");
    await expect(checkDm(client(new Error("timeout")), "u")).rejects.toThrow("Try again in a moment");
});

test("the time zone form goes on with what was asked, for that person only", async () => {
    holdRequest("ana", { kind: "remind", when: "tomorrow 11:00 dentist", what: "", link: null });
    const asked: string[] = [];
    const { c, saved } = component([], {
        readRequest: async (_r: unknown, userId: string) => {
            asked.push(userId);
            return async () => ({ kind: "remind", id: 7, at: new Date(NOW) });
        },
    });
    const bad = click("ana", "nowhere");
    await c.handleModal?.(bad.interaction, ["zone"], {} as never);
    expect(labels(bad.calls.at(-1)?.payload)).toEqual(["Set time zone"]);
    const eve = click("eve", "London");
    await c.handleModal?.(eve.interaction, ["zone"], {} as never);
    expect(textOf(eve.calls.at(-1)?.payload)).toContain("Your time zone is London.");
    const ana = click("ana", "são paulo");
    await c.handleModal?.(ana.interaction, ["zone"], {} as never);
    expect(asked).toEqual(["ana"]);
    expect(saved.at(-1)?.zone).toBe("America/Sao_Paulo");
    expect(textOf(ana.calls.at(-1)?.payload)).toContain("Got it, I'll remind you");
});

test("delivery marks only what was sent, and one failure doesn't stop the rest", async () => {
    const marked: number[] = [];
    const sent: string[] = [];
    const deliver = createDelivery({
        claimDue: async () => [reminder({ id: 1, user_id: "closed" }), reminder({ id: 2 })],
        markSent: async (id) => void marked.push(id),
        purge: async () => {},
    });
    const send = async (id: string) => {
        if (id === "closed") throw apiError(50007);
        sent.push(id);
    };
    await deliver({ isReady: () => false } as never);
    expect(sent).toEqual([]);
    await deliver({ isReady: () => true, users: { send } } as never);
    expect([sent, marked]).toEqual([["ana"], [2]]);
});

test("a late reminder says so, and the text can't pretend to be the bot", () => {
    const text = (row: ReminderRow, afterMs: number) => textOf(reminderCard(row, new Date(NOW + afterMs)));
    expect(text(reminder(), 5_000)).not.toContain("late");
    expect(text(reminder(), 2 * 3_600_000 + 61_000)).toContain("**2h late**");
    expect(text(reminder(), 5_000)).toContain("[Go to the message](https://discord.com/channels/1/2/3)");
    expect(text(reminder({ link: "https://discord.com/channels/@me/2" }), 0)).toContain("Go to the channel");
    expect(text(reminder({ content: "# big\n[x](http://y)" }), 0)).toContain("\\# big\n[x]\\(http://y)");
    expect(text(reminder({ content: "a".repeat(1000), link: null }), 0).length).toBeLessThan(4000);
    expect(textOf(snoozed(reminder()))).toContain("I'll remind you again");
});
