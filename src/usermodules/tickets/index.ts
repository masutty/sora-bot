import { defineCog } from "@/define";
import { TICKETS_SCHEMA } from "./migrations";

export default defineCog({
    name: "tickets",
    description: "Support tickets with panels, staff claiming and transcripts.",
    authors: [{ name: "masutty", id: 188851299255713792n }],

    commands: [],
    components: [],

    migrations: [TICKETS_SCHEMA],
});
