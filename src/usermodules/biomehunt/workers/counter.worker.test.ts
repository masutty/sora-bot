import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ChannelType } from "discord.js";
import * as guilds from "../repository/guilds.repository";
import * as users from "../repository/users.repository";
import { updateCounterForGuild } from "./counter.worker";

let spies: Array<{ mockRestore(): void }>;
beforeEach(() => {
    spies = [
        spyOn(users, "getGuildUserCounts").mockResolvedValue({ active: 1, idle: 0, inactive: 0 }),
        spyOn(guilds, "setCounterMessageId").mockResolvedValue(undefined),
    ];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
});

/** Updates a counter whose message fails to load with `code`; resolves with how many new ones were posted. */
async function update(code: number | string): Promise<{ sent: number; failed: boolean }> {
    let sent = 0;
    const channel = {
        type: ChannelType.GuildText,
        messages: {
            fetch: async () => {
                throw Object.assign(new Error("no"), { code });
            },
        },
        send: async () => {
            sent++;
            return { id: "new" };
        },
    };
    const config = { guild_id: "g", counter_channel_id: "c", counter_message_id: "m" } as never;
    const failed = await updateCounterForGuild({ channels: { fetch: async () => channel } } as never, config).then(
        () => false,
        () => true,
    );
    return { sent, failed };
}

test("a deleted counter is posted again", async () => {
    expect(await update(10008)).toEqual({ sent: 1, failed: false });
});

test("any other error posts no second counter and is left for the next tick", async () => {
    for (const code of [500, 50001, "ECONNRESET"]) expect(await update(code)).toEqual({ sent: 0, failed: true });
});
