import { expect, test } from "bun:test";
import { ChannelType } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defaultTicketDeps } from "./ticket.service";

const guild = {
    name: "Home",
    members: { me: { permissions: { bitfield: 1n } } },
    channels: {
        // No `fetch`: a deleted category must not cost a request on every open.
        cache: {
            get: (id: string) =>
                id === "gone" ? undefined : { id, name: id, type: ChannelType.GuildCategory, permissionsFor: () => ({ bitfield: 2n }) },
        },
    },
};
const deps = defaultTicketDeps({ guilds: { fetch: async () => guild } } as unknown as BotClient);
const parent = async (ids: Array<string | null>) => (await deps.inspectTarget("g1", ids)).parentId;

test("a ticket opens in its type's category, else the server's, else in none", async () => {
    expect(await parent(["own", "default"])).toBe("own");
    expect(await parent(["gone", "default"])).toBe("default");
    expect(await parent([null, "default"])).toBe("default");
    expect(await parent(["gone", "gone"])).toBeNull();
});
