import { type Client, RESTJSONErrorCodes, Routes } from "discord.js";
import { UserFacingError } from "@/define";
import { Logger } from "@/utils/logging";

const logger = new Logger("time.dm");

export type DmAccess = "open" | "closed" | "no-server";

const codeOf = (err: unknown) => (typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined);

/** Why a DM was refused, or null when the failure is about something else. */
export function dmRefusal(err: unknown): Exclude<DmAccess, "open"> | null {
    const code = codeOf(err);
    if (code === RESTJSONErrorCodes.CannotSendMessagesToThisUser) return "closed";
    if (code === RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds) return "no-server";
    return null;
}

/**
 * Whether the bot can DM this person, without sending them anything: Discord refuses an empty message
 * for being empty only after it accepts who it is for.
 */
export async function checkDm(client: Client, userId: string): Promise<DmAccess> {
    try {
        const dm = await client.users.createDM(userId);
        await client.rest.post(Routes.channelMessages(dm.id), { body: { content: "" } });
    } catch (err) {
        if (codeOf(err) === RESTJSONErrorCodes.CannotSendAnEmptyMessage) return "open";
        const refusal = dmRefusal(err);
        if (refusal) return refusal;
        logger.error(err instanceof Error ? err : new Error(String(err)));
    }
    throw new UserFacingError("I couldn't check if I can DM you, so I didn't set the reminder. Try again in a moment.");
}
