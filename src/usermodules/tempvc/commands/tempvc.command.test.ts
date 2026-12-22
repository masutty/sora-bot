import { expect, test } from "bun:test";
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { GuildCommandContext } from "@/define";
import command, { runTempVc, type TempVcCommandDeps } from "./tempvc.command";

interface Args {
    [name: string]: string | undefined;
}

function setup(sub: string | null, args: Args = {}, opts: { staff?: boolean; prefix?: boolean; wasBlocked?: boolean } = {}) {
    const calls: unknown[] = [];
    const replies: string[] = [];
    const deps: TempVcCommandDeps = {
        openSettings: async () => void calls.push("settings"),
        openFlags: async () => void calls.push("flags"),
        openGenerator: async (_c, channelId) => void calls.push(`generator ${channelId}`),
        isTempChannel: (id) => id === "temp",
        service: {
            rename: async (input) => {
                calls.push(input);
                return input.name;
            },
            block: async (input) => void calls.push(input),
            unblock: async ({ userId }) => {
                calls.push(`unblock ${userId}`);
                return opts.wasBlocked ?? true;
            },
        },
    };
    const user = async (name: string) => (args[name] ? { id: args[name]?.replace(/\D/g, ""), bot: args[name] === "<@999>" } : null);
    const ctx = {
        guild: { id: "g" },
        user: { id: "me" },
        member: { permissions: new PermissionsBitField(opts.staff ? PermissionFlagsBits.ManageChannels : 0n) },
        raw: { kind: opts.prefix ? "prefix" : "slash" },
        args: {
            getSubcommand: () => sub,
            getString: (name: string) => args[name] ?? null,
            isNamed: () => false,
            getUser: user,
            getChannel: async (name: string) =>
                args[name] ? { id: args[name], type: args[name] === "text" ? ChannelType.GuildText : ChannelType.GuildVoice } : null,
        },
        defer: async () => {},
        reply: async (p: { components: { toJSON(): unknown }[] }) => void replies.push(JSON.stringify(p.components.map((c) => c.toJSON()))),
    } as unknown as GuildCommandContext;
    return { calls, replies, run: () => runTempVc(ctx, deps) };
}

test("settings and a bare call open the menu, only for Manage Channels", async () => {
    for (const sub of [null, "settings"]) {
        const staff = setup(sub, {}, { staff: true });
        await staff.run();
        expect(staff.calls).toEqual(["settings"]);
        await expect(setup(sub).run()).rejects.toThrow("Manage Channels");
    }
});

test("the command itself is open to everyone, so rename works", () => {
    expect(command.permissions ?? []).toEqual([]);
    expect(command.options?.toJSON().default_member_permissions ?? null).toBeNull();
});

test("anyone names their own next channel; someone else's needs Manage Channels", async () => {
    const own = setup("rename", { name: "cave" });
    await own.run();
    expect(own.calls).toEqual([{ guildId: "g", targetId: "me", name: "cave" }]);
    await expect(setup("rename", { name: "cave", member: "<@123>" }).run()).rejects.toThrow("Manage Channels");
    const staff = setup("rename", { name: "cave", member: "<@123>" }, { staff: true });
    await staff.run();
    expect(staff.calls).toEqual([{ guildId: "g", targetId: "123", name: "cave" }]);
});

test("a prefix rename takes a name with spaces, and a mention at the end", async () => {
    const own = setup("rename", { name: "my", member: "cool room" }, { prefix: true });
    await own.run();
    expect(own.calls).toEqual([{ guildId: "g", targetId: "me", name: "my cool room" }]);
    const staff = setup("rename", { name: "my", member: "cool room <@123>" }, { prefix: true, staff: true });
    await staff.run();
    expect(staff.calls).toEqual([{ guildId: "g", targetId: "123", name: "my cool room" }]);
});

test("the rename reply says it is for the next channel", async () => {
    const t = setup("rename", { name: "cave" });
    await t.run();
    expect(t.replies[0]).toContain("Your next channel will be called **cave**.");
});

test("block needs staff, reads the duration, and refuses a bad one or a bot", async () => {
    await expect(setup("block", { member: "<@123>" }).run()).rejects.toThrow("Manage Channels");
    const t = setup("block", { member: "<@123>", duration: "7d", reason: "spam" }, { staff: true });
    await t.run();
    expect(t.calls).toEqual([{ guildId: "g", userId: "123", by: "me", seconds: 604_800, reason: "spam" }]);
    await expect(setup("block", { member: "<@123>", duration: "soon" }, { staff: true }).run()).rejects.toThrow("duration");
    await expect(setup("block", { member: "<@999>" }, { staff: true }).run()).rejects.toThrow("bot");
});

test("a prefix block without a duration reads everything as the reason", async () => {
    const t = setup("block", { member: "<@123>", duration: "keeps", reason: "spamming channels" }, { staff: true, prefix: true });
    await t.run();
    expect(t.calls).toEqual([{ guildId: "g", userId: "123", by: "me", seconds: null, reason: "keeps spamming channels" }]);
});

test("unblock says when there was no block", async () => {
    const t = setup("unblock", { member: "<@123>" }, { staff: true });
    await t.run();
    expect(t.replies[0]).toContain("can create voice channels again");
    await expect(setup("unblock", { member: "<@123>" }, { staff: true, wasBlocked: false }).run()).rejects.toThrow("isn't blocked");
});

test("a block longer than a year is refused instead of breaking the date", async () => {
    await expect(setup("block", { member: "<@123>", duration: "99999999999d" }, { staff: true }).run()).rejects.toThrow("1 year");
});

test("flags opens the flags menu, only for Manage Channels", async () => {
    const staff = setup("flags", {}, { staff: true });
    await staff.run();
    expect(staff.calls).toEqual(["flags"]);
    await expect(setup("flags").run()).rejects.toThrow("Manage Channels");
});

test("generator opens the menu of a voice channel, and refuses any other channel", async () => {
    const t = setup("generator", { channel: "vc" }, { staff: true });
    await t.run();
    expect(t.calls).toEqual(["generator vc"]);
    await expect(setup("generator", { channel: "vc" }).run()).rejects.toThrow("Manage Channels");
    await expect(setup("generator", { channel: "text" }, { staff: true }).run()).rejects.toThrow("voice channel");
    await expect(setup("generator", { channel: "temp" }, { staff: true }).run()).rejects.toThrow("temporary");
});
