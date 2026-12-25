/** What a user sees when something fails: one place for commands, Views and persistent components. */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, RESTJSONErrorCodes } from "discord.js";
import { getFailureQuip } from "@/utils/quips";
import { currentTrace, errorIdLine } from "@/utils/trace";
import { isOnBotWide } from "../modules/module-state";
import { describeCommandError, errorReply } from "./user-facing-error";

/** `feedback:member:report:<error id>:<user id>`, answered by the feedback module. */
export const REPORT_PREFIX = "feedback:member:report";

const MISSING_PERMISSION = "I'm missing a permission to do that. Ask an admin to check my role and this channel.";

export type FailureKind = "user" | "permission" | "internal";

export interface Failure {
    kind: FailureKind;
    text: string;
    /** "Report this", on an unexpected error only. */
    components: ActionRowBuilder<ButtonBuilder>[];
}

export interface FailureInput {
    /** The invocation's trace id. */
    ref: string | undefined;
    userId: string;
    /** The cog that failed. A failure of the feedback module can't be reported through it. */
    cog?: string;
}

/** Discord refused because of the bot's own permissions - something an admin fixes, not a bug. */
function isPermissionError(err: unknown): boolean {
    const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
    return code === RESTJSONErrorCodes.MissingPermissions || code === RESTJSONErrorCodes.MissingAccess;
}

/**
 * Only an unexpected error gets an Error ID and the report button. The user already knows what to do
 * about the other two kinds. Logging is up to the caller: everything but "user" should be logged.
 */
export function describeFailure(err: unknown, { ref, userId, cog }: FailureInput, canReport = isOnBotWide("feedback")): Failure {
    const view = describeCommandError(err);
    if (view.kind === "user") return { kind: "user", text: view.message, components: [] };
    if (isPermissionError(err)) return { kind: "permission", text: MISSING_PERMISSION, components: [] };
    const text = ref ? `${getFailureQuip()}\n${errorIdLine(ref)}` : getFailureQuip();
    if (!ref || !canReport || cog === "feedback") return { kind: "internal", text, components: [] };
    const report = new ButtonBuilder()
        .setCustomId(`${REPORT_PREFIX}:${ref}:${userId}`)
        .setLabel("Report this")
        .setStyle(ButtonStyle.Secondary);
    return { kind: "internal", text, components: [new ActionRowBuilder<ButtonBuilder>().addComponents(report)] };
}

/** The same for a handler of a View. `viewName` is `<cog>.<name>`. */
export const describeViewFailure = (err: unknown, userId: string, viewName: string): Failure =>
    describeFailure(err, { ref: currentTrace()?.ref, userId, cog: viewName.split(".")[0] });

/** A whole message about the failure. */
export const failurePayload = ({ text, components }: Failure) => {
    const body = errorReply(text);
    return { ...body, components: [...body.components, ...components] };
};

/** The text and its report button, for a private notice. */
export const failureNotice = ({ text: content, components }: Failure) => (components.length > 0 ? { content, components } : content);
