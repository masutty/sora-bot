import type { BotClient } from "@/core/bot-client";
import { getOrCreateGuildConfig } from "../repository/guilds.repository";
import { BiomeHuntError } from "../types";
import { updateCounterForGuild } from "../workers/counter.worker";

export async function forceCounterUpdate(client: BotClient, guildId: string): Promise<string> {
    const guildConfig = await getOrCreateGuildConfig(guildId);
    if (!guildConfig.counter_channel_id) {
        throw new BiomeHuntError("Live counter isn't configured for this server. Set one in `/admin settings`.");
    }
    await updateCounterForGuild(client, guildConfig);
    return `Live counter updated in <#${guildConfig.counter_channel_id}>.`;
}
