import type { ChannelRow, GeneratorRow } from "../types";

const generators = new Map<string, GeneratorRow>();
const channels = new Map<string, ChannelRow>();

/**
 * In-memory copy of `tc_generators` and `tc_channels`, so voice events about any other channel never
 * reach the database. Every write path keeps it in step with the tables.
 */
export const state = {
    load(allGenerators: GeneratorRow[], allChannels: ChannelRow[]): void {
        state.clear();
        for (const row of allGenerators) generators.set(row.channel_id, row);
        for (const row of allChannels) channels.set(row.channel_id, row);
    },
    clear(): void {
        generators.clear();
        channels.clear();
    },

    isGenerator: (id: string): boolean => generators.has(id),
    addGenerator(row: GeneratorRow): void {
        generators.set(row.channel_id, row);
    },
    removeGenerator(id: string): void {
        generators.delete(id);
    },
    generatorsOf: (guildId: string): string[] => [...generators.values()].filter((g) => g.guild_id === guildId).map((g) => g.channel_id),

    channel: (id: string): ChannelRow | undefined => channels.get(id),
    setChannel(row: ChannelRow): void {
        channels.set(row.channel_id, row);
    },
    removeChannel(id: string): void {
        channels.delete(id);
    },
    channelsOf: (guildId: string): ChannelRow[] => [...channels.values()].filter((c) => c.guild_id === guildId),
    /** Every server with a generator or an open channel. */
    guildIds: (): string[] => [...new Set([...generators.values(), ...channels.values()].map((row) => row.guild_id))],
};
