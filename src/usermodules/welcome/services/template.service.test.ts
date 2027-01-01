import { expect, test } from "bun:test";
import { defaultConfig, type Person } from "../types";
import { buildMessage } from "../views/message.view";
import { expand, truncate } from "./template.service";

const person: Person = { id: "111", username: "ana_b", displayName: "Ana", avatarUrl: "https://cdn.test/a.png" };
const server = { name: "Home", memberCount: 7 };

test("every variable is replaced, and {user} is a mention", () => {
    const template = "{user}|{username}|{userid}|{userdisplay}|{server}|{membercount}";
    expect(expand(template, person, server)).toBe("<@111>|ana\\_b|111|Ana|Home|7");
});

test("unknown things stay as typed, including object members", () => {
    expect(expand("{nope} {constructor} {User}", person, server)).toBe("{nope} {constructor} {User}");
});

test("a name is never expanded again", () => {
    const tricky = { ...person, displayName: "{server} $& $1" };
    expect(expand("{userdisplay}", tricky, server)).toBe("{server} $& $1");
});

test("markdown in names is escaped", () => {
    const out = expand("{userdisplay}", { ...person, displayName: "# **big** [x](https://a.test)" }, server);
    expect(out).not.toStartWith("# ");
    expect(out).toContain("\\*\\*big");
    expect(out).not.toContain(" [x](");
    expect(expand("{server}", person, { ...server, name: "_x_" })).toBe("\\_x\\_");
});

test("truncate keeps line breaks and never splits a surrogate pair", () => {
    expect(truncate("a\nb", 10)).toBe("a\nb");
    expect(truncate("ab😀cd", 4)).toBe("ab…");
});

test("plain text is cut at 2000 and container text at 4000", () => {
    const config = { ...defaultConfig("welcome"), template: "{server}".repeat(180) };
    const long = { name: "x".repeat(100), memberCount: 1 };
    const plain = buildMessage({ ...config, style: "plain" }, person, long);
    expect("content" in plain && plain.content.length).toBe(2000);
    const container = JSON.stringify(buildMessage(config, person, long));
    expect(/x+…/.exec(container)?.[0].length).toBe(4000);
});

test("container options: black is a color, avatar and image are optional", () => {
    const config = { ...defaultConfig("welcome"), accentColor: 0, showAvatar: false, imageUrl: "https://a.test/b.png" };
    const json = JSON.stringify(buildMessage(config, person, server));
    expect(json).toContain('"accent_color":0');
    expect(json).not.toContain(person.avatarUrl);
    expect(json).toContain("https://a.test/b.png");
});

test("a name can't pass for a mention", () => {
    const out = expand("{userdisplay}", { ...person, displayName: "<@999>" }, server);
    expect(out).not.toContain("<@999>");
});
