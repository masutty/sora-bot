import { expect, test } from "bun:test";
import { flatten, labels, message, textOf, thread } from "../feedback.test-utils";
import { parseId, plainName, quote, safe, tidy } from "../services/text";
import { settings } from "../settings";
import { buildCard, buildDm, buildMemberPage, buildOwnerPage, memberPages, ownerPages } from "./thread.view";

const size = (payload: unknown) => flatten(payload).reduce((sum, c) => sum + (c.content?.length ?? 0), 0);
const wrap = (container: unknown) => ({ components: [container] });

/** 1000 characters, after `tidy`, that grow the most when quoted or escaped. */
const NASTY = ["x".repeat(1000), "a\n".repeat(500), "](".repeat(500), ">\n".repeat(500), "*".repeat(1000), "# a\n".repeat(250)].map(tidy);

test("no text makes a message Discord refuses", () => {
    for (const text of NASTY) {
        const talk = Array.from({ length: 12 }, (_, i) => message(i % 3 === 2 ? "owner" : "member", text));
        const t = thread(
            { content: text, username: "_".repeat(32), guild_name: "*".repeat(100), version: "v".repeat(60), error_id: "abcdefgh" },
            talk,
        );
        const all = [
            buildCard(t, ["a.png", "b.png", "c.png"]),
            buildDm(t, true),
            ...memberPages(t).map((_, i, pages) => wrap(buildMemberPage(pages, i, ["https://a", "https://b", "https://c"]))),
            ...ownerPages(t).map((entries) => wrap(buildOwnerPage(t, entries, ["https://a"]))),
        ];
        for (const payload of all) {
            expect(size(payload)).toBeLessThanOrEqual(4000);
            expect(flatten(payload).length).toBeLessThanOrEqual(40);
            expect(flatten(payload).every((c) => c.content !== "")).toBe(true);
        }
    }
});

test("a long text is cut on the card with See all, and whole in the pages", () => {
    const long = `${"word ".repeat(199)}END`;
    const t = thread({}, [message("member", long)]);
    expect(textOf(buildCard(t, []))).not.toContain("END");
    expect(labels(buildCard(t, []))).toContain("See all");
    expect(ownerPages(t).flat().join()).toContain("END");
    expect(memberPages(t).flat().join()).toContain("END");
    expect(labels(buildCard(thread(), []))).toEqual(["Reply", "Done", "Block"]);
});

test("the card counts the messages it leaves out", () => {
    const talk = Array.from({ length: 6 }, (_, i) => message("member", `m${i}`));
    const text = textOf(buildCard(thread({}, talk), []));
    expect(text).toContain("**2 earlier messages**");
    expect(text).not.toContain("> m1");
});

test("a done card offers Reopen, and a blocked member Unblock", () => {
    expect(labels(buildCard(thread({ status: "done", blocked: true }), []))).toEqual(["Reopen", "Unblock"]);
});

test("a member's text can't look like the bot's or hide a link", () => {
    expect(safe("# Big\n-# small\n> quote\n[site](http://evil)")).toBe("\\# Big\n\\-# small\n\\> quote\n[site]\\(http://evil)");
    expect(quote("a\n**From:** x", 100)).toBe("> a\n> **From:** x");
    expect(plainName("**x** [a](b)")).toBe("\\*\\*x\\*\\* \\[a\\]\\(b\\)");
    expect(buildCard(thread({ content: "@everyone" }), []).allowedMentions).toEqual({ parse: [] });
});

test("the member never sees who answered", () => {
    const t = thread({}, [message("owner", "hi")]);
    expect(JSON.stringify(buildDm(t, true))).not.toContain("<@");
    expect(memberPages(t).flat().join()).not.toContain("<@");
});

test("blank and invisible text is empty", () => {
    for (const text of ["", " \n ", "\u200b\u200b", "\u2060 \u202e"]) expect(tidy(text)).toBe("");
    expect(tidy("a\0b\n\n\n\nc  ")).toBe("ab\n\nc");
    expect(tidy("👨‍👩‍👧")).toBe("👨‍👩‍👧");
});

test("only a database id is an id", () => {
    expect(parseId("12")).toBe(12);
    for (const bad of [undefined, "", "0", "-1", "1.5", "1e3", "99999999999", "1 or 1"]) expect(parseId(bad)).toBeNull();
    expect(settings.cardMessages).toBe(4);
});
