/** Time and reminder tunables. */
export const settings = {
    maxReminders: 25,
    /** One year, leap years included. */
    maxDaysAhead: 366,
    maxText: 1000,
    listPerPage: 5,
    /** Under the 15 minutes Discord lets a private message be edited for. */
    viewTimeoutMs: 10 * 60_000,
    /** How long a command waits for the time zone form. */
    zoneWaitMs: 10 * 60_000,
    deliveryTickMs: 3_000,
    deliveryBatch: 10,
    /** A reminder that can't be sent is tried again until this long after its time. */
    giveUpHours: 48,
    /** From here on the reminder says that it is late. */
    lateSeconds: 120,
    /** Sent reminders stay this long, so their "In 1 hour" buttons work. */
    keepSentDays: 7,
    colors: { accent: 0x5865f2, done: 0x248046, late: 0xf0b232 },
} as const;
