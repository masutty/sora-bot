import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { config } from "@/config";
import * as guilds from "@/database/guild.repository";
import type { CommandDefinition } from "@/types";
import type { BotClient } from "../bot-client";
import { cooldownStore } from "../limits/cooldown-store";
import { cacheModule, registerToggle, setCachedModules } from "../modules/module-state";
import { aliasCommands } from "./command-aliases";
import type { CommandContext } from "./command-context";
import { registerCommandHandlers } from "./command-handler";
import * as notice from "./prefix-notice";

const prefix = config.bot.defaultPrefix;
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
let spies: { mockRestore(): void }[] = [];
let notices: string[] = [];

beforeEach(() => {
    notices = [];
    cooldownStore.clear();
    spies = [
        spyOn(guilds, "getGuildPrefix").mockResolvedValue(prefix),
        spyOn(notice, "sendPrefixNotice").mockImplementation(async (call) => void notices.push(call.command)),
    ];
    registerToggle("t-off", { default: false });
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    registerToggle("t-off", undefined);
    setCachedModules([]);
});

function setup() {
    const ran: string[] = [];
    const ban = {
        name: "ban",
        description: "ban",
        cog: "t-off",
        run: async (ctx: { reply(p: string): Promise<unknown> }) => {
            ran.push("ban");
            await ctx.reply("done");
        },
        executeAutocomplete: async () => void ran.push("autocomplete"),
    } as unknown as CommandDefinition;
    const client = Object.assign(new EventEmitter(), {
        commands: { get: (name: string) => (name === "ban" ? ban : undefined) },
    }) as unknown as BotClient;
    registerCommandHandlers(client);

    const replies: unknown[] = [];
    const say = async (content: string) => {
        client.emit(Events.MessageCreate, {
            content,
            author: { id: "u", username: "u", bot: false },
            guild: { id: "g" },
            member: { permissions: { has: () => true } },
            channel: { isSendable: () => true, send: async () => {} },
            reply: async (p: unknown) => {
                replies.push(p);
                return {};
            },
        } as never);
        await settle();
    };
    const interact = async (kind: "command" | "autocomplete") => {
        const answers: unknown[] = [];
        client.emit(Events.InteractionCreate, {
            commandName: "ban",
            guildId: "g",
            user: { id: "u" },
            isAutocomplete: () => kind === "autocomplete",
            isChatInputCommand: () => kind === "command",
            isContextMenuCommand: () => false,
            isUserContextMenuCommand: () => false,
            isMessageContextMenuCommand: () => false,
            respond: async (p: unknown) => void answers.push(p),
            reply: async (p: unknown) => void answers.push(p),
        } as never);
        await settle();
        return answers;
    };
    return { ran, replies, say, interact };
}

test("a prefix command of a module that is off is silent, with no notice", async () => {
    const { ran, replies, say } = setup();
    await say(`${prefix}ban`);
    expect([ran, replies, notices]).toEqual([[], [], []]);
});

test("switched on, the same command runs and offers the notice", async () => {
    cacheModule("g", "t-off", true);
    const { ran, replies, say } = setup();
    await say(`${prefix}ban`);
    expect(ran).toEqual(["ban"]);
    expect(replies).toHaveLength(1);
    expect(notices).toContain("ban");
});

test("an unknown command offers no notice", async () => {
    const { say } = setup();
    await say(`${prefix}play`);
    expect(notices).toEqual([]);
});

test("a stale slash command gets a private refusal, and autocomplete an empty list", async () => {
    const { ran, interact } = setup();
    const [reply] = (await interact("command")) as { flags: number; components: unknown[] }[];
    expect(JSON.stringify(reply?.components)).toContain("This module is off in this server.");
    expect((reply?.flags ?? 0) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(await interact("autocomplete")).toEqual([[]]);
    expect(ran).toEqual([]);
});

test("autocomplete gives nothing to someone the command would refuse", async () => {
    const ran: string[] = [];
    const secret = {
        name: "ban",
        description: "ban",
        adminOnly: true,
        run: async () => {},
        executeAutocomplete: async () => void ran.push("autocomplete"),
    } as unknown as CommandDefinition;
    const client = Object.assign(new EventEmitter(), { commands: { get: () => secret } }) as unknown as BotClient;
    registerCommandHandlers(client);
    const ask = async (isAdministrator: boolean) => {
        const answers: unknown[] = [];
        client.emit(Events.InteractionCreate, {
            commandName: "ban",
            guildId: "g",
            user: { id: "u" },
            member: { permissions: { has: () => isAdministrator } },
            isAutocomplete: () => true,
            isChatInputCommand: () => false,
            isContextMenuCommand: () => false,
            isUserContextMenuCommand: () => false,
            isMessageContextMenuCommand: () => false,
            respond: async (p: unknown) => void answers.push(p),
        } as never);
        await settle();
        return answers;
    };
    expect(await ask(false)).toEqual([[]]);
    expect(ran).toEqual([]);
    await ask(true);
    expect(ran).toEqual(["autocomplete"]);
});

/** One command and a way to call it from both sides, with every answer kept. */
function bench(def: Partial<CommandDefinition>) {
    const ran: string[] = [];
    const command = {
        name: "go",
        description: "go",
        run: async (ctx: { mode: string; reply(p: string): Promise<unknown> }) => {
            ran.push(ctx.mode);
            await ctx.reply("done");
        },
        ...def,
    } as unknown as CommandDefinition;
    const all = new Map([command, ...aliasCommands(command)].map((c) => [c.name, c]));
    const client = Object.assign(new EventEmitter(), { commands: all }) as unknown as BotClient;
    registerCommandHandlers(client);
    const answers: string[] = [];
    const say = async (content: string, opts: { user?: string; channel?: object; guild?: object; requests?: string[] } = {}) => {
        client.emit(Events.MessageCreate, {
            content: prefix + content,
            author: { id: opts.user ?? "u", username: "u", bot: false },
            guild: { id: "g", ...opts.guild },
            member: { permissions: { has: () => false } },
            channel: { isSendable: () => true, send: async () => {}, ...opts.channel },
            reply: async (p: unknown) => {
                answers.push(JSON.stringify(p));
                return { delete: async () => {} };
            },
        } as never);
        await settle();
    };
    const slash = async (user = "u", name = "go") => {
        const i = {
            commandName: name,
            guildId: "g",
            guild: { id: "g" },
            user: { id: user, username: user },
            member: null,
            replied: false,
            deferred: false,
            options: { getSubcommand: () => null, getSubcommandGroup: () => null, data: [] },
            isAutocomplete: () => false,
            isChatInputCommand: () => true,
            isContextMenuCommand: () => false,
            isUserContextMenuCommand: () => false,
            isMessageContextMenuCommand: () => false,
            reply: async (p: unknown) => void answers.push(JSON.stringify(p)),
            fetchReply: async () => ({}),
        };
        client.emit(Events.InteractionCreate, i as never);
        await settle();
    };
    return { ran, answers, say, slash };
}

test("past 5 commands in 10 s, prefix is told once and slash every time, and nothing runs", async () => {
    const { ran, answers, say, slash } = bench({});
    for (let i = 0; i < 3; i++) await say("go");
    for (let i = 0; i < 2; i++) await slash();
    expect(ran).toHaveLength(5);
    answers.length = 0;
    await say("go");
    await say("go");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toContain("Slow down. Try again in");
    await slash();
    await slash();
    expect(answers).toHaveLength(3);
    expect(ran).toHaveLength(5);
});

test("a command's cooldown: refused inside the window, and free when a guard refused the use", async () => {
    const limited = bench({ cooldown: { windowMs: 60_000 } });
    await limited.slash();
    await limited.slash();
    await limited.say("go");
    await limited.say("go");
    expect(limited.ran).toEqual(["slash"]);
    expect(limited.answers.filter((a) => a.includes("You just used this. Try again in"))).toHaveLength(1);

    cooldownStore.clear();
    const guarded = bench({ adminOnly: true, cooldown: { windowMs: 60_000 } });
    await guarded.say("go");
    expect(guarded.ran).toEqual([]);
    expect(cooldownStore.check([{ key: "command:go|u:u", uses: 1, windowMs: 60_000 }], Date.now()).ok).toBe(true);
});

test("an alias shares the cooldown of its subcommand", async () => {
    const options = new SlashCommandBuilder()
        .setName("go")
        .setDescription("go")
        .addSubcommand((s) => s.setName("far").setDescription("far"));
    const { ran, say } = bench({ options, aliases: ["far"], subcommandCooldowns: { far: { windowMs: 60_000 } } } as never);
    await say("far");
    await say("go far");
    expect(ran).toEqual(["prefix"]);
});

test("a bot owner's command doesn't exist for anyone else", async () => {
    const { ran, answers, say, slash } = bench({ botOwnerOnly: true });
    await say("go");
    expect(answers).toEqual([]);
    await slash();
    await slash("u", "nothing");
    expect(answers[0]).toContain("Unknown command.");
    expect(answers[0]).toBe(answers[1] as string);
    config.bot.ownerIds.push("boss");
    try {
        await say("go", { user: "boss" });
    } finally {
        config.bot.ownerIds.pop();
    }
    expect(ran).toEqual(["prefix"]);
});

test("where the bot can't write, neither the answer nor the error asks Discord", async () => {
    let typed = 0;
    const { ran, answers, say } = bench({
        run: async (ctx: CommandContext) => {
            ran.push("ran");
            await ctx.defer();
            await ctx.reply("done");
        },
    } as never);
    const room = (allowed: boolean, thread = false) => ({
        guild: { members: { me: {} } },
        channel: {
            isThread: () => thread,
            sendTyping: async () => void typed++,
            permissionsFor: () => ({
                has: (bits: bigint[]) =>
                    allowed && bits.includes(thread ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages),
            }),
        },
    });
    await say("go", room(false));
    expect([ran.length, answers.length, typed]).toEqual([1, 0, 0]);
    await say("go", room(true));
    await say("go", room(true, true));
    expect([ran.length, answers.length, typed]).toEqual([3, 2, 2]);
});
