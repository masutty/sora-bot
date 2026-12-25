/** Feedback tunables: limits, sizes and colors. */
export const settings = {
    /** One feedback per member in this time. */
    cooldownMinutes: 5,
    maxPerDay: 10,
    /** Replies a member can send in a row before someone answers. */
    maxRepliesInARow: 5,
    replyCooldownSeconds: 10,
    maxText: 1000,
    maxImages: 3,
    /** All images of one feedback together: Discord's limit for one message of a bot. */
    maxImageBytes: 10 * 1024 * 1024,
    imageTimeoutMs: 15_000,
    /** Messages the card shows; "See all" has the rest. */
    cardMessages: 4,
    listPerPage: 5,
    viewTimeoutMs: 10 * 60_000,
    /** The owner's reply form inside /bot feedback. */
    replyFormMs: 14 * 60_000,
    retryMs: 5 * 60_000,
    retryBatch: 5,
    colors: { waiting: 0x5865f2, answered: 0xf0b232, done: 0x248046 },
} as const;
