import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { Events, MessageFlags } from "discord.js";
import { config } from "@/config";
import * as guilds from "@/database/guild.repository";
import type { CommandDefinition } from "@/types";
import type { BotClient } from "../bot-client";
import { cacheModule, registerToggle, setCachedModules } from "../modules/module-state";
import { registerCommandHandlers } from "./command-handler";
import * as notice from "./prefix-notice";

const prefix = config.bot.defaultPrefix;
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
let spies: { mockRestore(): void }[] = [];
let notices: string[] = [];

beforeEach(() => {
    notices = [];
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
