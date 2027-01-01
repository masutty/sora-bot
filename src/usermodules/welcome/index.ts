import { defineCog } from "@/define";
import welcomeCommand from "./commands/welcome.command";
import { WELCOME_SCHEMA } from "./migrations";
import { clearChannel, getMessage } from "./repository/messages.repository";
import { createWelcomeEvents } from "./services/events.service";

export default defineCog({
    name: "welcome",
    title: "Welcome and goodbye",
    description: "Posts a message when someone joins or leaves.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    toggle: { default: false, cleanupEvents: ["channelDelete"] },

    commands: [welcomeCommand],

    migrations: [WELCOME_SCHEMA],

    events: createWelcomeEvents({ load: getMessage, clearChannel }),
});
