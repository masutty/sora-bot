/**
 * Runs work with the same key one at a time, in the order it came, and different keys side by side. In-process
 * is enough: the bot runs as a single process.
 */
export function createTurns(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
    const last = new Map<string, Promise<unknown>>();
    return async (key, work) => {
        const run = (last.get(key) ?? Promise.resolve()).then(work);
        const tail = run.catch(() => undefined);
        last.set(key, tail);
        try {
            return await run;
        } finally {
            if (last.get(key) === tail) last.delete(key);
        }
    };
}
