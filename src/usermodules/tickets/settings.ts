import type { AuthorPerms } from "./types";

/** Tickets tunables - limits, defaults and Discord text limits. */
export const settings = {
    authorPerms: {
        attachFiles: true,
        embedLinks: true,
        addReactions: true,
        externalEmojis: true,
        voiceMessages: false,
        appCommands: true,
        mentionEveryone: false,
    } satisfies AuthorPerms,
    maxQuestions: 5,
    maxTypes: 25,
    maxPanels: 25,
    listPerPage: 5,
    maxOpenPerUserCap: 10,
    defaultWelcome: "Hi {user}, thanks for reaching out. Staff will be with you soon.",
    defaultTypeName: "General Support",
    defaultTypeEmoji: "🛠️",
    accentColor: 0x5865f2,
    closeConfirmMs: 60_000,
    takeoverConfirmMs: 60_000,
    modalWaitMs: 15 * 60_000,
    /** A close that didn't finish in this time (the bot restarted) can be started again. Longer than the slowest close. */
    closeLeaseMs: 10 * 60_000,
    /** Attempts to open a ticket, whatever the panel. A dismissed form costs nothing. */
    openCooldown: { uses: 2, windowMs: 60_000, scope: "user", key: "tickets:open" },
    /** A longer ticket keeps its newest messages, and the transcript says so. The bytes are of the finished file, and leave room for attachments. */
    maxTranscriptMessages: 5_000,
    maxTranscriptBytes: 4 * 1024 * 1024,
    /** Transcripts of the whole bot: two are made at once, and this many more closes wait. */
    transcriptQueue: { concurrent: 2, queue: 8 },
    downloadTimeoutMs: 15_000,
    /** Attachments re-uploaded with the close log: total bytes, and files per message (the transcript takes one slot). */
    maxLogUploadBytes: 8 * 1024 * 1024,
    maxLogFiles: 10,
    /** Discord limits for modals. */
    limits: {
        modalTitle: 45,
        inputLabel: 45,
        placeholder: 100,
    },
} as const;
