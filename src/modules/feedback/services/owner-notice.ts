import { userMention } from "@/utils/format";
import { quote } from "@/utils/text";
import type { OwnerReplyResult } from "./feedback.service";

export const NOT_FOUND = "This feedback doesn't exist anymore.";

export const blockNotice = (userId: string, blocked: boolean) =>
    `${userMention(userId)} ${blocked ? "can't send feedback anymore." : "can send feedback again."}`;

/** Why the text didn't go out, with the text itself. Null when it did. */
export function replyProblem(result: OwnerReplyResult, userId: string, text: string, closing: boolean): string | null {
    if (result === "sent") return null;
    if (result === "gone") return NOT_FOUND;
    const reason =
        result === "done"
            ? "This feedback is already done. Reopen it to reply."
            : closing
              ? `Set to done, but ${userMention(userId)}'s DMs are closed, so your message wasn't sent.`
              : `${userMention(userId)}'s DMs are closed, so your reply wasn't sent.`;
    return `${reason}\n${quote(text, 1700)}`;
}
