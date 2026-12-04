import { expect, test } from "bun:test";
import { isMessageGone } from "./view-engine";

test("a deleted message (Discord's Unknown Message, 10008) counts as gone; other errors don't", () => {
    expect(isMessageGone(Object.assign(new Error("Unknown Message"), { code: 10008 }))).toBe(true);
    expect(isMessageGone(Object.assign(new Error("Missing Access"), { code: 50001 }))).toBe(false);
    expect(isMessageGone(new Error("boom"))).toBe(false);
});
