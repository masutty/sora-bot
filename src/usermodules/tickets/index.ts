import { defineCog } from "@/define";
import { Logger } from "@/utils/logging";
import ticketCommand from "./commands/ticket.command";
import { confirmComponent, openComponent, pickComponent } from "./components/open.component";
import { ticketActionsComponent } from "./components/ticket-actions.component";
import { PANELS_POSTED, TICKETS_CLOSING, TICKETS_SCHEMA, TYPES_CONFIRM } from "./migrations";
import { listStaffRoleIds } from "./repository/guilds.repository";
import { defaultTicketDeps, markChannelDeleted } from "./services/ticket.service";

const logger = new Logger("tickets");

export default defineCog({
    name: "tickets",
    title: "Tickets",
    description: "Support tickets with panels, staff claiming and transcripts.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    toggle: { default: false, cleanupEvents: ["channelDelete"] },

    commands: [ticketCommand],
    staffRoles: listStaffRoleIds,
    components: [openComponent(), pickComponent(), confirmComponent(), ticketActionsComponent()],

    events: {
        async channelDelete(client, channel) {
            if (channel.isDMBased()) return;
            await markChannelDeleted(defaultTicketDeps(client), channel.id).catch((err) =>
                logger.error(err instanceof Error ? err : new Error(String(err))),
            );
        },
    },

    migrations: [TICKETS_SCHEMA, TICKETS_CLOSING, PANELS_POSTED, TYPES_CONFIRM],
});
