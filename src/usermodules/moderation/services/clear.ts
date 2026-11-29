import { type Message, PermissionFlagsBits } from "discord.js";
import { UserFacingError } from "@/define";

export const CLEAR_WINDOW_MS = 10 * 60 * 1000;

/** Discord's bulk delete refuses messages older than 14 days; a minute of margin keeps a borderline one from failing the batch. */
export const BULK_DELETE_MAX_AGE_MS = 14 * 86400 * 1000 - 60_000;

/** Discord fetches and bulk deletes at most 100 messages per call. */
const BATCH = 100;

/** The channel the clear functions need. */
export interface ClearChannel {
    /** discord.js returns a Collection (a Map of id -> Message), so only its `values()` are read. */
    messages: { fetch(options: { limit: number; before?: string }): Promise<{ values(): Iterable<Message> }> };
    bulkDelete(ids: string[], filterOld: boolean): Promise<{ size: number }>;
}

/** Throws a UserFacingError unless the bot's permissions in the channel include Manage Messages. */
export function assertBotCanClear(permissions: { has(permission: bigint): boolean } | null | undefined): void {
    if (!permissions?.has(PermissionFlagsBits.ManageMessages)) throw new UserFacingError("I need Manage Messages here.");
}

const invokedName = (m: Message, prefix: string): string | null =>
    m.content.startsWith(prefix) ? (m.content.slice(prefix.length).trim().split(/\s+/)[0]?.toLowerCase() ?? "") : null;

/**
 * Deletes, among the last 100 messages of the last 10 minutes, the prefix invocations of
 * `commandNames` by anyone and the bot's replies to them. With `slashReplies`, the bot's slash command replies go
 * too. `invocationId` (the clear command itself) is left for the caller and not counted. Returns how many
 * messages were deleted.
 */
export async function clearCommandMessages(
    channel: ClearChannel,
    opts: {
        prefix: string;
        commandNames: ReadonlySet<string>;
        botId: string;
        now: number;
        slashReplies?: boolean;
        invocationId?: string;
    },
): Promise<number> {
    const fetched = await channel.messages.fetch({ limit: BATCH });
    const since = opts.now - CLEAR_WINDOW_MS;
    const recent = [...fetched.values()].filter((m) => m.createdTimestamp >= since);
    const invocations = recent.filter((m) => {
        if (m.author.bot) return false;
        const name = invokedName(m, opts.prefix);
        return name !== null && opts.commandNames.has(name);
    });
    const ids = new Set(invocations.map((m) => m.id));
    const replies = recent.filter(
        (m) =>
            m.author.id === opts.botId &&
            ((m.reference?.messageId && ids.has(m.reference.messageId)) || (opts.slashReplies && m.interactionMetadata)),
    );
    const targets = [...invocations, ...replies].map((m) => m.id).filter((id) => id !== opts.invocationId);
    if (targets.length === 0) return 0;
    return (await channel.bulkDelete(targets, true)).size;
}

/**
 * Deletes the `count` newest messages older than `beforeId` (all of the channel when it is not given), pinned
 * messages and messages past Discord's 14 day bulk delete limit excepted. Returns how many were deleted.
 */
export async function clearRecentMessages(channel: ClearChannel, opts: { count: number; beforeId?: string; now: number }): Promise<number> {
    let remaining = opts.count;
    let before = opts.beforeId;
    let deleted = 0;
    while (remaining > 0) {
        const limit = Math.min(BATCH, remaining);
        const page = [...(await channel.messages.fetch({ limit, before })).values()].sort(
            (a, b) => b.createdTimestamp - a.createdTimestamp,
        );
        if (page.length === 0) break;
        const fresh = page.filter((m) => m.createdTimestamp >= opts.now - BULK_DELETE_MAX_AGE_MS);
        const targets = fresh.filter((m) => !m.pinned).map((m) => m.id);
        if (targets.length > 0) deleted += (await channel.bulkDelete(targets, true)).size;
        remaining -= targets.length;
        // A short page is the start of the channel, and a stale message means every older one is stale too.
        if (page.length < limit || fresh.length < page.length) break;
        before = page[page.length - 1]?.id;
    }
    return deleted;
}
