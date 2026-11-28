import { expect, test } from "bun:test";
import { renderTemplate } from "./template";

const vars = { user: "<@1>", username: "sora", type: "Help", number: 7, channel: "<#2>", server: "Home" };

test("replaces every variable, repeated ones included", () => {
    expect(renderTemplate("{user} {username} {type} #{number} {channel} {server} {user}", vars)).toBe("<@1> sora Help #7 <#2> Home <@1>");
});

test("unknown tokens stay as written", () => {
    expect(renderTemplate("{nope} {user}", vars)).toBe("{nope} <@1>");
});

test("values are not expanded again", () => {
    expect(renderTemplate("{username}", { ...vars, username: "{server}" })).toBe("{server}");
});
