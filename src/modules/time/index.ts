import { defineCog } from "@/define";
import remindersCommand from "./commands/reminders.command";
import remindmeCommand from "./commands/remindme.command";
import timeCommand from "./commands/time.command";
import { timeComponent } from "./components/time.component";
import { TIME_SCHEMA } from "./migrations";
import deliveryWorker from "./workers/delivery.worker";

// Always on, with no switch per server: people add these commands to their account and use them anywhere.
export default defineCog({
    name: "time",
    title: "Time",
    description: "Discord timestamps from a typed time, and reminders by DM.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    migrations: [TIME_SCHEMA],
    commands: [timeCommand, remindmeCommand, remindersCommand],
    components: [timeComponent()],
    workers: [deliveryWorker],
});
