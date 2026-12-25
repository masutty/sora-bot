import { defineCog } from "@/define";
import vanityCommand from "./commands/vanity.command";
import { chooseComponent } from "./components/choose.component";
import { VANITY_SCHEMA } from "./migrations";
import { deleteRole } from "./repository/grants.repository";

export default defineCog({
    name: "vanity",
    title: "Vanity roles",
    description: "Roles members turn on and off themselves, once staff grant them.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    toggle: { default: false, cleanupEvents: ["roleDelete"] },

    commands: [vanityCommand],
    components: [chooseComponent()],
    migrations: [VANITY_SCHEMA],

    events: {
        roleDelete: (_client, role) => deleteRole(role.guild.id, role.id),
    },
});
