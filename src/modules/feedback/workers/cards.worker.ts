import { defineWorker } from "@/define";
import { feedbackService } from "../services/feedback.service";
import { settings } from "../settings";

/** Posts or edits the cards that failed, e.g. while the channel was not reachable. */
export default defineWorker({
    name: "cards",
    intervalMs: settings.retryMs,
    run: (client) => feedbackService(client).retryCards(),
});
