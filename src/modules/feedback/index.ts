import { setBotWideSwitch } from "@/core/modules/module-state";
import { defineCog } from "@/define";
import feedbackCommand from "./commands/feedback.command";
import { memberComponent } from "./components/member.component";
import { ownerComponent } from "./components/owner.component";
import { FEEDBACK_SCHEMA } from "./migrations";
import { startDelivery } from "./services/delivery";
import cardsWorker from "./workers/cards.worker";

export default defineCog({
    name: "feedback",
    title: "General",
    description: "Members report bugs and send ideas to the bot owner.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    migrations: [FEEDBACK_SCHEMA],
    commands: [feedbackCommand],
    components: [memberComponent(), ownerComponent()],
    workers: [cardsWorker],
    // Before login, so the first slash sync already knows if /feedback is on.
    start: startDelivery,
    stop: () => setBotWideSwitch("feedback", undefined),
});
