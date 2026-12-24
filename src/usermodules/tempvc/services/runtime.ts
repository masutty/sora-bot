import type { BotClient } from "@/core/bot-client";
import { isModuleEnabled } from "@/define";
import * as blocks from "../repository/blocks.repository";
import * as channels from "../repository/channels.repository";
import * as generators from "../repository/generators.repository";
import * as guilds from "../repository/guilds.repository";
import * as names from "../repository/names.repository";
import { ShortLivedTracker } from "./antispam";
import { createGateway, type Gateway } from "./gateway";
import { createNotifier } from "./notifier";
import { createRoomService, type RoomService } from "./room.service";

export interface TempVcRuntime {
    service: RoomService;
    gateway: Gateway;
}

let runtime: TempVcRuntime | null = null;

/** The one service of this process, built on first use so the events and the command share its queues and timers. */
export function tempVcRuntime(client: BotClient): TempVcRuntime {
    if (!runtime) {
        const gateway = createGateway(client);
        const notifier = createNotifier({
            guildName: (guildId) => client.guilds.cache.get(guildId)?.name ?? "this server",
            async dm(userId, payload) {
                await client.users.send(userId, payload);
            },
            async send(channelId, payload) {
                const channel = await client.channels.fetch(channelId);
                if (!channel?.isSendable()) throw new Error(`Channel ${channelId} can't be written to`);
                await channel.send(payload);
            },
            now: Date.now,
        });
        runtime = {
            gateway,
            service: createRoomService({
                repo: { ...guilds, ...generators, ...channels, ...names, ...blocks },
                gateway,
                notifier,
                tracker: new ShortLivedTracker(),
                enabled: (guildId) => isModuleEnabled(guildId, "tempvc"),
                now: Date.now,
                after(ms, fn) {
                    const timer = setTimeout(fn, ms);
                    return () => clearTimeout(timer);
                },
            }),
        };
    }
    return runtime;
}
