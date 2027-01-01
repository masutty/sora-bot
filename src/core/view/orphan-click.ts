import { AttachmentBuilder, type MessageComponentInteraction, MessageFlags, type ModalSubmitInteraction } from "discord.js";
import { formatCodeblock, NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import type { ViewPayload } from "./view";
import { stripInteractive, toJsonList } from "./view-engine";

const logger = new Logger("core.view.orphan");

const EXPIRED = "This menu expired. Run the command again.";
const FORM_EXPIRED = "This form expired, so nothing was saved.";
const MAX_CONTENT = 2000;

/**
 * Messages a View session is listening on, counted (a new View may take over a message before
 * the old session closes). A View's clicks reach it through its own collector; the component
 * router only answers a click when no session listens on its message.
 */
const listening = new Map<string, number>();

export function markViewListening(messageId: string): void {
    listening.set(messageId, (listening.get(messageId) ?? 0) + 1);
}

export function markViewClosed(messageId: string): void {
    const n = (listening.get(messageId) ?? 0) - 1;
    if (n > 0) listening.set(messageId, n);
    else listening.delete(messageId);
}

export function hasLiveView(messageId: string): boolean {
    return listening.has(messageId);
}

/** The slice of a discord.js MessageComponentInteraction that `answerOrphanClick` uses. */
export type OrphanClick = Pick<MessageComponentInteraction, "customId" | "update" | "reply" | "followUp"> & {
    message: { components: unknown[] };
};

/**
 * Answers a click nothing listens to - a View whose session died with the process (a restart or
 * deploy keeps its message, buttons included), or a component no cog owns anymore. Without this,
 * Discord shows "This interaction failed" on every click, forever. It strips the dead controls
 * from the message (Link buttons stay) and tells the clicker the menu expired.
 */
export async function answerOrphanClick(i: OrphanClick): Promise<void> {
    logger.info(`click on a dead menu: ${i.customId}`);
    const components = stripInteractive(toJsonList(i.message.components as ViewPayload["components"]));
    const note = { content: EXPIRED, flags: MessageFlags.Ephemeral as const, allowedMentions: NO_PINGS };
    // An edit Discord rejects (e.g. a Components V2 message left with nothing) still gets the note.
    const stripped = await i.update({ components } as never).then(
        () => true,
        () => false,
    );
    await (stripped ? i.followUp(note) : i.reply(note)).catch((err: unknown) =>
        logger.warn(`couldn't answer a dead menu click: ${err instanceof Error ? err.message : String(err)}`),
    );
}

/** The slice of a discord.js ModalSubmitInteraction that `answerOrphanModal` uses. */
export type OrphanModal = Pick<ModalSubmitInteraction, "customId" | "reply"> & {
    fields: { fields: { values(): Iterable<unknown> } };
};

/** The notice with the typed text, or with a file when the text is too long for a message or would break its code block. */
export function expiredFormNotice(typed: string[]): { content: string; files?: AttachmentBuilder[] } {
    if (typed.length === 0) return { content: FORM_EXPIRED };
    const content = `${FORM_EXPIRED} This is what you typed:\n${typed.map((t) => formatCodeblock(t, "")).join("\n")}`;
    if (content.length <= MAX_CONTENT && !typed.some((t) => t.includes("```"))) return { content };
    const file = new AttachmentBuilder(Buffer.from(typed.join("\n\n"), "utf8"), { name: "your-text.txt" });
    return { content: `${FORM_EXPIRED} What you typed is in the file.`, files: [file] };
}

/** Answers a form nobody waits for (it took too long, or the bot restarted) and gives the typed text back. */
export async function answerOrphanModal(i: OrphanModal): Promise<void> {
    logger.info(`submit of a dead form: ${i.customId}`);
    const typed = [...i.fields.fields.values()]
        .map((field) => (field as { value?: unknown }).value)
        .filter((value): value is string => typeof value === "string" && value.trim() !== "");
    await i
        .reply({ ...expiredFormNotice(typed), flags: MessageFlags.Ephemeral, allowedMentions: NO_PINGS })
        .catch((err: unknown) => logger.warn(`couldn't answer a dead form: ${err instanceof Error ? err.message : String(err)}`));
}
