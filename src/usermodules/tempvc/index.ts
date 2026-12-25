import { defineCog } from "@/define";
import { Logger } from "@/utils/logging";
import tempVcCommand from "./commands/tempvc.command";
import { createTempVcEvents } from "./events";
import { TEMPVC_SCHEMA } from "./migrations";
import { listChannels } from "./repository/channels.repository";
import { listGenerators } from "./repository/generators.repository";
import { tempVcRuntime } from "./services/runtime";
import { state } from "./services/state";

const logger = new Logger("tempvc");

/** Waits before each retry of the first load: 5s, 30s, 2m, then 5m until it works. */
const RETRY_MS = [5_000, 30_000, 120_000, 300_000];

export default defineCog({
    name: "tempvc",
    title: "Temp voice",
    description: "Voice channels created when someone joins.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    // Every event may be the one that empties an open channel; `useGenerator` is what checks the switch.
    toggle: {
        default: false,
        cleanupEvents: ["voiceStateUpdate", "channelDelete", "guildAvailable", "guildCreate", "guildMemberRemove"],
    },

    commands: [tempVcCommand],
    migrations: [TEMPVC_SCHEMA],
    events: createTempVcEvents({ service: (client) => tempVcRuntime(client).service }),

    async onReady(client) {
        const load = async (attempt: number): Promise<void> => {
            try {
                state.load(await listGenerators(), await listChannels());
                await tempVcRuntime(client).service.reconcile();
            } catch (err) {
                logger.error(err instanceof Error ? err : new Error(String(err)));
                const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] as number;
                setTimeout(() => void load(attempt + 1), wait).unref();
            }
        };
        // Not awaited: a slow database or many waiting members must not hold the boot.
        void load(0);
    },
});
