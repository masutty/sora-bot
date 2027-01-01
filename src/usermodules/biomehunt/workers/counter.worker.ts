import { ChannelType, ContainerBuilder, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import { Logger } from "@/utils/logging";
import { getGuildsWithCounterEnabled, setCounterMessageId } from "../repository/guilds.repository";
import { getGuildUserCounts } from "../repository/users.repository";
import { clearLogDedup, describeDiscordError, guildLog } from "../services/guild-log.service";
import { settings } from "../settings";
import type { GuildConfigRow } from "../types";

const logger = new Logger("biomehunt.workers.counter");
const runner = createFairRunner(settings.queues.counters);

function buildCounterContainer(counts: Record<"active" | "idle" | "inactive", number>): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            [
                "**Macro Activity Counter**",
                `- 🟢 Active: \`${counts.active}\``,
                `- 🟡 Idle: \`${counts.idle}\``,
                `- 🔴 Inactive: \`${counts.inactive}\``,
                `-# Last updated: <t:${Math.floor(Date.now() / 1000)}:R>`,
            ].join("\n"),
        ),
    );
    return container;
}

/** Updates (or creates) the live counter message for a single guild. Guild must have `counter_channel_id` set. */
export async function updateCounterForGuild(client: BotClient, guildConfig: GuildConfigRow): Promise<void> {
    if (!guildConfig.counter_channel_id) throw new Error(`Guild ${guildConfig.guild_id} has no counter channel configured`);

    const channel = await client.channels.fetch(guildConfig.counter_channel_id);
    if (channel?.type !== ChannelType.GuildText) throw new Error(`Counter channel for guild ${guildConfig.guild_id} isn't a text channel`);

    const counts = await getGuildUserCounts(guildConfig.guild_id);
    const payload = { flags: MessageFlags.IsComponentsV2 as const, components: [buildCounterContainer(counts)] };

    let updated = false;
    if (guildConfig.counter_message_id) {
        try {
            const existing = await channel.messages.fetch(guildConfig.counter_message_id);
            await existing.edit(payload);
            updated = true;
        } catch (err) {
            // Any other error may pass: a second counter would stay next to the one still there.
            const code = (err as { code?: unknown } | null)?.code;
            if (code !== RESTJSONErrorCodes.UnknownMessage && code !== RESTJSONErrorCodes.UnknownChannel) throw err;
        }
    }

    if (!updated) {
        const sent = await channel.send(payload);
        await setCounterMessageId(guildConfig.guild_id, sent.id);
    }
}

async function tick(client: BotClient): Promise<void> {
    // Bot isn't (or isn't yet) in some guilds - skip them quietly instead of hitting the API and
    // logging "Missing Access" forever for a guild it was removed from.
    const guilds = (await getGuildsWithCounterEnabled()).filter((g) => client.guilds.cache.has(g.guild_id));

    await runner.run(
        guilds,
        (guildConfig) => ({ guildId: guildConfig.guild_id, key: guildConfig.guild_id }),
        async (guildConfig) => {
            try {
                logger.debug(`Updating counter for guild ${guildConfig.guild_id}`);
                await updateCounterForGuild(client, guildConfig);
                clearLogDedup(guildConfig.guild_id, "counter");
            } catch (err) {
                await guildLog(client, guildConfig.guild_id, {
                    kind: "warning",
                    title: "⚠️ Couldn't update the live counter",
                    body: `The counter in <#${guildConfig.counter_channel_id}> wasn't updated: ${describeDiscordError(err)}.`,
                    dedupKey: "counter",
                });
                throw err;
            }
        },
    );
}

export const counterWorker = defineWorker({
    name: "counter",
    intervalMs: settings.workers.counterTickMs,
    run: tick,
});
