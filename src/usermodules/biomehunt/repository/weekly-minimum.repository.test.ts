import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the weekly minimum leaves out members who left the server", () => {
    const source = readFileSync(join(__dirname, "weekly-minimum.repository.ts"), "utf8");
    const weekActivity = source.slice(source.indexOf("function getWeekActivity"));
    expect(weekActivity).toContain("u.left_at IS NULL");
});

test("the guild's active time, behind the Network's active members, leaves them out too", () => {
    const source = readFileSync(join(__dirname, "activity.repository.ts"), "utf8");
    const start = source.indexOf("function getGuildActiveSecondsBetween");
    expect(source.slice(start, source.indexOf("export async function", start))).toContain("u.left_at IS NULL");
});
