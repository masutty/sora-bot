export const settings = {
    maxInputBytes: 25 * 1024 * 1024,
    /** Width x height x frames. Stops a small file that decodes to a huge image. */
    maxInputPixels: 25_000_000,
    downloadTimeoutMs: 15_000,
    /** Just under the 10 MiB a bot can upload to a server without boosts. */
    maxOutputBytes: 9.5 * 1024 * 1024,
    /** Longest side in pixels. The next one is tried only when the GIF is over `maxOutputBytes`. */
    gifSides: [800, 480, 320],
    /** For all the sizes together. The conversion really stops: it runs on the bot's own CPU. */
    encodeTimeoutMs: 15_000,
    gifCooldown: { uses: 1, windowMs: 20_000, scope: "user" as const },
    /** Conversions of the whole bot: one runs, and this many more wait. */
    encodeQueue: { concurrent: 1, queue: 5 },
};
