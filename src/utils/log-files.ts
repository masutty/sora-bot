/** The dated log files on disk: which exist, in order, and which have to go. */
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

export interface LogFile {
    name: string;
    kind: "combined" | "error";
    date: string;
    /** 0 for the day's first file, then 1, 2... each time one is full. */
    part: number;
}

const LOG_FILE = /^(combined|error)-(\d{4}-\d{2}-\d{2})\.log(?:\.(\d+))?$/;

export function parseLogFile(name: string): LogFile | null {
    const match = LOG_FILE.exec(name);
    return match ? { name, kind: match[1] as LogFile["kind"], date: match[2] as string, part: Number(match[3] ?? 0) } : null;
}

/** Newest first. By number, not by name: part 10 comes after part 9. */
export async function listLogFiles(dir: string): Promise<LogFile[]> {
    const files = (await readdir(dir)).map(parseLogFile).filter((f): f is LogFile => f !== null);
    return files.sort((a, b) => b.date.localeCompare(a.date) || b.part - a.part);
}

/** Deletes the oldest files until the rest fit in `maxBytes`, and any from before `keepSince`. The newest of each kind stays: it is being written. */
export async function pruneLogFiles(dir: string, limits: { maxBytes: number; keepSince: string }): Promise<string[]> {
    const removed: string[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const file of await listLogFiles(dir)) {
        const path = join(dir, file.name);
        const size = await stat(path).then(
            (s) => s.size,
            () => 0,
        );
        const isCurrent = !seen.has(file.kind);
        seen.add(file.kind);
        if (isCurrent || (file.date >= limits.keepSince && total + size <= limits.maxBytes)) {
            total += size;
            continue;
        }
        await unlink(path).then(
            () => removed.push(file.name),
            () => {},
        );
    }
    return removed;
}
