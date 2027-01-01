import { expect, test } from "bun:test";
import { type GuildMember, PermissionFlagsBits, type User } from "discord.js";
import { registerToggle } from "@/core/modules/module-state";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import type { CommandDefinition } from "@/types";
import help, { type HelpModule, helpModules, helpView } from "./help.command";
import type { SearchViewer } from "./search.command";

const member = (perms: bigint[] = []) =>
    ({
        permissions: { has: (p: bigint) => perms.includes(p) || perms.includes(PermissionFlagsBits.Administrator) },
    }) as unknown as GuildMember;

const viewer = (over: Partial<SearchViewer> = {}): SearchViewer => ({
    user: { id: "u1" } as unknown as User,
    member: member(),
    inGuild: true,
    mode: "prefix",
    prefix: "s!",
    ...over,
});

const cmd = (name: string, module: string, def: Partial<CommandDefinition> = {}): CommandDefinition =>
    ({ name, description: `${name} things`, showOnHelp: true, module, ...def }) as CommandDefinition;

const commands = [
    cmd("ping", "General"),
    cmd("warn", "Moderation", { permissions: [PermissionFlagsBits.ModerateMembers] }),
    cmd("cases", "Moderation", { permissions: [PermissionFlagsBits.ModerateMembers] }),
    cmd("modlogs", "Moderation", { permissions: [PermissionFlagsBits.ModerateMembers], aliasOf: "cases" }),
    cmd("mclear", "Moderation", { permissions: [PermissionFlagsBits.ModerateMembers], modes: "prefix" }),
    cmd("bh", "Biome hunting"),
    cmd("secret", "General", { showOnHelp: false }),
];

const names = (modules: HelpModule[]) => modules.map((m) => [m.title, m.commands.map((c) => [c.name, ...c.aliases].join("+"))]);

test("groups by module in title order and hides what the viewer can't run", async () => {
    expect(names(await helpModules(commands, viewer()))).toEqual([
        ["Biome hunting", ["bh"]],
        ["General", ["ping"]],
    ]);
});

test("a moderator sees moderation, with the alias on its command", async () => {
    const mod = viewer({ member: member([PermissionFlagsBits.ModerateMembers]) });
    expect(names(await helpModules(commands, mod))).toEqual([
        ["Biome hunting", ["bh"]],
        ["General", ["ping"]],
        ["Moderation", ["warn", "cases+modlogs", "mclear"]],
    ]);
});

test("prefix-only commands are left out of a slash help", async () => {
    const mod = viewer({ mode: "slash", member: member([PermissionFlagsBits.ModerateMembers]) });
    const moderation = (await helpModules(commands, mod)).find((m) => m.title === "Moderation");
    expect(moderation?.commands.map((c) => c.name)).toEqual(["warn", "cases"]);
});

const text = (p: ViewPayload) => JSON.stringify(p.components);

test("Open shows a module with descriptions, Back returns home", async () => {
    const modules: HelpModule[] = [
        { title: "General", commands: [{ name: "ping", description: "Checks bot latency.", aliases: [] }] },
        { title: "Moderation", commands: [{ name: "cases", description: "List cases.", aliases: ["modlogs"] }] },
    ];
    const fake = createFakeViewTransport();
    void fake.run(helpView(modules, "s!"), undefined, "u1");
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("`cases` `modlogs`");
    expect(text(fake.lastPayload())).not.toContain("List cases.");

    await fake.emit(fake.click("open:1", "u1"));
    expect(text(fake.lastPayload())).toContain("`s!cases` - List cases. Also `s!modlogs`.");

    await fake.emit(fake.click("back", "u1"));
    expect(text(fake.lastPayload())).toContain("**General**");
});

test("past nine modules the home drops the Open buttons to stay under Discord's limit", async () => {
    const modules = Array.from({ length: 12 }, (_, i) => ({
        title: `M${i}`,
        commands: [{ name: `c${i}`, description: "x", aliases: [] }],
    }));
    const fake = createFakeViewTransport();
    void fake.run(helpView(modules, "s!"), undefined, "u1");
    await fake.flush();
    expect(text(fake.lastPayload())).not.toContain("Open");
});

test("nine modules with Open buttons and Close fit in Discord's 40 components, and Close ends it", async () => {
    const modules = Array.from({ length: 9 }, (_, i) => ({ title: `M${i}`, commands: [{ name: `c${i}`, description: "x", aliases: [] }] }));
    const fake = createFakeViewTransport();
    const result = fake.run(helpView(modules, "s!"), undefined, "u1");
    await fake.flush();
    expect(text(fake.lastPayload()).match(/"type":\d+/g)).toHaveLength(40);
    await fake.emit(fake.click("close", "u1"));
    expect(await result).toBeUndefined();
    expect(fake.closed).toBe(1);
});

test("an unknown name is repeated short and without backticks; an owner's command is unknown too", async () => {
    const owner = cmd("patch", "Core", { botOwnerOnly: true });
    const ask = (typed: string) =>
        help.run?.({
            args: { getString: () => typed },
            mode: "slash",
            user: { id: "u1" },
            guild: null,
            client: { commands: new Map([["patch", owner]]) },
        } as never);
    await expect(ask("patch")).rejects.toThrow("Command `patch` not found.");
    const error = await Promise.resolve(ask(`a\`b${"x".repeat(200)}`)).catch((err: Error) => err.message);
    expect(String(error).match(/`/g)).toHaveLength(2);
    expect(String(error).length).toBeLessThanOrEqual("Command `` not found.".length + 50);
});

test("visibleTo hides a command the guards would let through", async () => {
    const gated = cmd("ban", "Moderation", { visibleTo: (m) => m.permissions.has(PermissionFlagsBits.BanMembers) });
    expect(names(await helpModules([gated], viewer()))).toEqual([]);
    expect(names(await helpModules([gated], viewer({ member: member([PermissionFlagsBits.BanMembers]) })))).toEqual([
        ["Moderation", ["ban"]],
    ]);
});

test("the commands of a module that is off here are left out", async () => {
    registerToggle("t-help", { default: false });
    try {
        const list = [cmd("ping", "General", { cog: "core" }), cmd("ticket", "Tickets", { cog: "t-help" })];
        expect((await helpModules(list, viewer({ guildId: "g" }))).map((m) => m.title)).toEqual(["General"]);
    } finally {
        registerToggle("t-help", undefined);
    }
});
