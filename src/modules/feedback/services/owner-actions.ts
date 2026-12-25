/** What the card in the channel and `/bot feedback` both do. */
import type { FeedbackService } from "./feedback.service";
import { replyProblem } from "./owner-notice";

/** Returns what to tell the owner, or null when it worked. */
export async function sendReply(service: FeedbackService, id: number, userId: string, by: string, text: string): Promise<string | null> {
    return replyProblem(await service.ownerReply(id, by, text), userId, text, false);
}

/** Closes the feedback, with `text` as the last message when there is one. Closed DMs don't keep it open. */
export async function closeFeedback(
    service: FeedbackService,
    id: number,
    userId: string,
    by: string,
    text: string,
): Promise<string | null> {
    const result = text ? await service.ownerReply(id, by, text, true) : null;
    if (result === null || result === "dms-closed") await service.setStatus(id, "done", by);
    return result && replyProblem(result, userId, text, true);
}
