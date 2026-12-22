import { expect, test } from "bun:test";
import { TempVcError } from "../types";
import { checkName, fillTemplate, hasLink, lowestFree } from "./naming";

const vars = { userName: "ana", userDisplay: "Ana", userId: "1", number: 3 };

test("fills every variable and keeps unknown ones as typed", () => {
    expect(fillTemplate("{user_display} {user_name} {user_id} {number} {nope}", vars, true)).toBe("Ana ana 1 3 {nope}");
});

test("a display name with a link becomes the username only when links are blocked", () => {
    const linky = { ...vars, userDisplay: "discord.gg/abc" };
    expect(fillTemplate("{user_display}", linky, true)).toBe("ana");
    expect(fillTemplate("{user_display}", linky, false)).toBe("discord.gg/abc");
});

test("a blank result falls back to the username and a long one is cut to 100", () => {
    expect(fillTemplate("{user_display}", { ...vars, userDisplay: "   " }, true)).toBe("ana");
    expect(fillTemplate("x".repeat(150), vars, true)).toHaveLength(100);
});

test("a variable inside a display name is not filled again", () => {
    expect(fillTemplate("{user_display}", { ...vars, userDisplay: "{user_id}" }, true)).toBe("{user_id}");
});

test("hasLink spots links and invites, not version numbers", () => {
    for (const s of ["https://a.com", "discord.gg/x", "join discord.com/invite/x", "DISCORD.GG/x"]) expect(hasLink(s)).toBe(true);
    for (const s of ["ana v2.0", "Kiko FM"]) expect(hasLink(s)).toBe(false);
});

test("checkName trims, and refuses blank, long and linked names", () => {
    expect(checkName("  hi  ", true)).toBe("hi");
    expect(checkName("discord.gg/x", false)).toBe("discord.gg/x");
    for (const bad of ["   ", "x".repeat(101), "discord.gg/x"]) expect(() => checkName(bad, true)).toThrow(TempVcError);
});

test("lowestFree fills the first gap", () => {
    expect(lowestFree([1, 2, 4])).toBe(3);
    expect(lowestFree([])).toBe(1);
});

test("{number+N} starts counting later, and only plain additions work", () => {
    const vars = { userName: "ana", userDisplay: "{number+1}", userId: "1", number: 3 };
    expect(fillTemplate("Room {number+2} of {number}", vars, true)).toBe("Room 5 of 3");
    expect(fillTemplate("Room { number + 10 }", vars, true)).toBe("Room 13");
    expect(fillTemplate("{user_display}", vars, true)).toBe("{number+1}");
    for (const typed of ["{number-1}", "{number+}", "{number+99999}", "{user_id+1}"]) expect(fillTemplate(typed, vars, true)).toBe(typed);
});
