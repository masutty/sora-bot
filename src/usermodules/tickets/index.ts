import { defineCog } from "@/define";
import { Logger } from "@/utils/logging";
import { TICKETS_SCHEMA } from "./migrations";
import { defaultTicketDeps, markChannelDeleted } from "./services/ticket.service";

const logger = new Logger("tickets");

export default defineCog({
    name: "tickets",
    description: "Support tickets with panels, staff claiming and transcripts.",
    authors: [{ name: "masutty", id: 188851299255713792n }],

    commands: [],
    components: [],

    events: {
        async channelDelete(client, channel) {
            if (channel.isDMBased()) return;
            await markChannelDeleted(defaultTicketDeps(client), channel.id).catch((err) =>
                logger.error(err instanceof Error ? err : new Error(String(err))),
            );
        },
    },

    migrations: [TICKETS_SCHEMA],
});
