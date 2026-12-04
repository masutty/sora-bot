import { expect, test } from "bun:test";
import type { MessageComponentInteraction } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { chooseComponent } from "./choose.component";

test("a member with no vanity roles is told so, privately", async () => {
    const replies: unknown[] = [];
    const interaction = {
        isButton: () => true,
        guildId: "g",
        user: { id: "u" },
        deferReply: async (opts: unknown) => replies.push(opts),
        editReply: async (payload: unknown) => replies.push(payload),
    } as unknown as MessageComponentInteraction;
    const component = chooseComponent({
        service: { choices: async () => ({ roles: [], unreachable: [] }), apply: async () => ({ text: "", on: [] }) },
        roleName: () => "",
    });
    await component.handle(interaction, ["open"], {} as BotClient);
    expect(replies[1]).toEqual({ content: "You don't have any vanity roles." });
});
