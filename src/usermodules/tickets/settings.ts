import type { AuthorPerms } from "./types";

/** Tickets tunables - limits, defaults and Discord text limits. */
export const settings = {
    authorPerms: {
        attachFiles: true,
        embedLinks: true,
        addReactions: true,
        externalEmojis: true,
        voiceMessages: false,
        appCommands: false,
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
    modalWaitMs: 5 * 60_000,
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
