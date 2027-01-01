/** Too many jobs are waiting already. */
export class QueueFullError extends Error {
    constructor() {
        super("The queue is full");
    }
}

export interface Limiter {
    /** Runs the job when its turn comes. Rejects with QueueFullError when too many wait. */
    run<T>(job: () => Promise<T>): Promise<T>;
    /** For refusing early; `run` has the last word. */
    readonly isFull: boolean;
}

/** At most `concurrent` jobs at once and `queue` more waiting, first come first served. */
export function createLimiter({ concurrent, queue }: { concurrent: number; queue: number }): Limiter {
    let running = 0;
    const waiting: (() => void)[] = [];
    const isFull = () => running >= concurrent && waiting.length >= queue;
    return {
        get isFull() {
            return isFull();
        },
        async run(job) {
            if (isFull()) throw new QueueFullError();
            // A job that ends hands its place to the next one, so `running` stays as it is.
            if (running >= concurrent) await new Promise<void>((resolve) => waiting.push(resolve));
            else running++;
            try {
                return await job();
            } finally {
                const next = waiting.shift();
                if (next) next();
                else running--;
            }
        },
    };
}
