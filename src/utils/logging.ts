import { stripVTControlCharacters } from "node:util";
import winston from "winston";
import DailyRotateFile from "winston-daily-rotate-file";
import { BufferTransport, logBuffer } from "./log-buffer";
import { pruneLogFiles } from "./log-files";
import { currentTrace, formatTrace, type TraceContext } from "./trace";

const { combine, timestamp, printf, colorize, errors } = winston.format;

/**
 * Custom level ranking - `verbose` sits BELOW `debug` (higher number = less severe = more
 * detail), the opposite of winston's built-in npm levels (where verbose=4 < debug=5). This is
 * deliberate: it lets `debug` mean "normal diagnostic detail" and `verbose` mean "the extra
 * noisy stuff" (macro/biome parsing traces) - console at `debug` shows the former without the
 * latter; bump to `verbose` to see everything.
 */
export const customLevels = {
    levels: { error: 0, warn: 1, info: 2, debug: 3, verbose: 4 },
    colors: { error: "red", warn: "yellow", info: "green", debug: "blue", verbose: "gray" },
};

winston.addColors(customLevels.colors);

const LEVEL_WIDTH = 7; // longest used level: "verbose"

/** Longest part of each kind a log entry keeps. Members type much of what ends up here. */
const MAX_MESSAGE = 2_000;
const MAX_META_VALUE = 1_000;
const MAX_META = 4_000;
const MAX_STACK = 8_000;

const clipLong = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")}… (${text.length - max} more characters)` : text;

function stringify(value: unknown): string {
    return JSON.stringify(
        value,
        (_, v) => (typeof v === "bigint" ? v.toString() : typeof v === "string" ? clipLong(redactTokens(v), MAX_META_VALUE) : v),
        2,
    );
}

const ESCAPES: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

/** One line, whatever a member typed: a line break could otherwise write a log entry that never happened, and ESC could drive the terminal. */
export function oneLine(text: string): string {
    return text.replace(/[\p{Cc}\u2028\u2029]/gu, (c) => ESCAPES[c] ?? `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`);
}

/** A stack keeps its line breaks, but an error's message is in it too: no line of it may look like the start of an entry. */
function stackLines(stack: string): string {
    return stack
        .split(/\r\n|[\n\r\u2028\u2029]/)
        .map((line) => oneLine(line.replace(/^(?=\d{4}-\d{2}-\d{2} )/, "  ")))
        .join("\n");
}

/** Before the colors, so a cut never lands inside one, and after the tokens are gone, so it never leaves half of one. */
const safeText = winston.format((info) => {
    info.message = clipLong(oneLine(redactTokens(String(info.message))), MAX_MESSAGE);
    if (info.stack) info.stack = clipLong(stackLines(redactTokens(String(info.stack))), MAX_STACK);
    return info;
});

/** A webhook's or interaction's token is part of its URL, and whoever has it can post there. Discord.js errors carry that URL. */
export function redactTokens(text: string): string {
    return text.replace(/((?:webhooks|interactions)\/\d+\/)[\w-]{30,}/g, "$1[token]");
}

const logFormat = printf(({ level, message, timestamp, namespace, stack, trace: traceCtx, ...meta }) => {
    // level is already colorized - strip ANSI to measure true display length
    const displayLen = stripVTControlCharacters(level).length;
    const padding = " ".repeat(Math.max(0, LEVEL_WIDTH - displayLen));
    const traceText = formatTrace(traceCtx as TraceContext | undefined);
    const ns = (namespace ? ` [${namespace}]` : "") + (traceText ? ` (${traceText})` : "");
    const trace = stack ? `\n${stack}` : "";
    const metadata = Object.keys(meta).length ? `\n${clipLong(stringify(meta), MAX_META)}` : "";
    message = message + metadata;

    return redactTokens(`${timestamp} ${level}${padding}${ns}: ${message}${trace}`);
});

// Shared, colorize-free base - safe to reuse across transports since it never adds ANSI codes.
const commonFormat = combine(errors({ stack: true }), safeText(), timestamp({ format: "YYYY-MM-DD HH:mm:ss" }));

export const plainFormat = combine(commonFormat, logFormat);

/**
 * Valid levels this app actually uses - restricts what `setLogLevel` accepts so a typo can't
 * silently no-op. Ordered least to most verbose.
 */
export const LOG_LEVELS = ["error", "warn", "info", "debug", "verbose"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

// Each transport owns its own complete format chain (including whether to colorize) - do NOT
// also set a `format` on the logger itself. Winston applies the logger-level format before
// handing off to transports, so a shared `colorize()` there bakes ANSI codes into `info.level`
// for every transport, including file ones that never asked for color (this bit us once already).
const consoleTransport = new winston.transports.Console({
    level: process.env.CONSOLE_LOG_LEVEL ?? "info",
    format: combine(commonFormat, colorize({ all: true }), logFormat),
});

// Rotation knobs, shared by both rotated files below.
export const LOG_RETENTION_DAYS = process.env.LOG_RETENTION_DAYS ?? "14";

// A file also ends when it reaches this size (e.g. "20m"): the next one gets a number at the end of its name.
const LOG_MAX_SIZE = process.env.LOG_MAX_SIZE || "20m";

/** Every log file together. The library counts days or files but never bytes, so `pruneLogFiles` does it each time a file starts. */
const LOG_MAX_TOTAL_BYTES = 500 * 1024 * 1024;

function pruneLogs(): void {
    // Tests log to the same folder as the bot.
    if (process.env.NODE_ENV === "test") return;
    const keepSince = new Date(Date.now() - Number.parseInt(LOG_RETENTION_DAYS, 10) * 86_400_000).toISOString().slice(0, 10);
    pruneLogFiles("logs", { maxBytes: LOG_MAX_TOTAL_BYTES, keepSince }).catch(() => {});
}

// Full detail (whatever `shared.level` allows), dated files - the place to look for verbose/debug
// traces after the fact.
const combinedFileTransport = new DailyRotateFile({
    filename: "logs/combined-%DATE%.log",
    datePattern: "YYYY-MM-DD",
    maxFiles: `${LOG_RETENTION_DAYS}d`,
    maxSize: LOG_MAX_SIZE,
    format: plainFormat,
});

// On start, and then whenever a day or a full file ends.
combinedFileTransport.on("new", pruneLogs);

const shared = winston.createLogger({
    levels: customLevels.levels,
    // Governs what reaches `combinedFileTransport` (debug by default - full detail, but NOT the
    // even-noisier `verbose` tier; bump to "verbose" to also capture macro/biome parsing traces).
    // The console has its own, quieter level above.
    level: process.env.LOG_LEVEL ?? "debug",
    transports: [
        // Console stays quiet by default - debug-level noise (macro/biome parsing traces) never
        // shows up here, only in the rotated file below.
        consoleTransport,
        combinedFileTransport,

        // In-memory tail for the owner-only `/bot log live` feed - no own level, so it sees
        // whatever `shared.level` lets through (same lines as the combined file).
        new BufferTransport(logBuffer, { format: plainFormat }),

        // Errors only, same rotation - a quick "did anything critical happen" check without
        // wading through debug noise. Deliberately not exposed to `setLogLevel` - this file's
        // whole point is "errors only", always.
        new DailyRotateFile({
            filename: "logs/error-%DATE%.log",
            datePattern: "YYYY-MM-DD",
            maxFiles: `${LOG_RETENTION_DAYS}d`,
            maxSize: LOG_MAX_SIZE,
            level: "error",
            format: plainFormat,
        }),
    ],
});

/**
 * Changes the console's or the combined file's minimum log level at runtime - no restart needed.
 */
export function setLogLevel(target: "console" | "file", level: LogLevel): void {
    if (target === "console") consoleTransport.level = level;
    else shared.level = level;
}

export function getLogLevels(): { console: string; file: string } {
    return { console: consoleTransport.level ?? "info", file: shared.level };
}

/**
 * `fetch()` only throws a generic "TypeError: fetch failed" - the real reason lives in `err.cause`.
 * A failed TCP connect (e.g. a hostname that resolves to both IPv4 and IPv6, and both attempts
 * fail - Node's "happy eyeballs" algorithm) can also surface as an `AggregateError` whose own
 * `.message` is empty - the real per-attempt reasons live in `.errors`, not `.cause`. Both are
 * walked here, recursively, since either can nest further (an `.errors` entry can itself have a
 * `.cause`, or be another `AggregateError`).
 */
function formatErrorChain(err: Error, depth = 0): string {
    if (depth >= 5) return "...";

    const lines = [err.stack ?? err.message];

    const subErrors = (err as { errors?: unknown[] }).errors;

    if (Array.isArray(subErrors)) {
        for (const sub of subErrors) {
            lines.push(sub instanceof Error ? `- ${formatErrorChain(sub, depth + 1)}` : `- ${stringify(sub)}`);
        }
    }

    const cause = (err as { cause?: unknown }).cause;

    if (cause !== undefined) {
        lines.push(cause instanceof Error ? `Caused by: ${formatErrorChain(cause, depth + 1)}` : `Caused by: ${stringify(cause)}`);
    }

    return lines.join("\n");
}

/** Attaches the current trace (who/what/which invocation) to a log call - rendered by `logFormat`, never in the JSON metadata dump. */
function withTrace(meta?: object): object | undefined {
    const trace = currentTrace();
    return trace ? { ...meta, trace } : meta;
}

export class Logger {
    private readonly child: winston.Logger;

    constructor(namespace: string) {
        this.child = shared.child({ namespace });
    }

    info(message: string, meta?: object): void {
        this.child.info(message, withTrace(meta));
    }

    warn(message: string, meta?: object): void {
        this.child.warn(message, withTrace(meta));
    }

    error(message: string | Error, meta?: object): void {
        if (message instanceof Error) {
            this.child.error(message.message, {
                stack: formatErrorChain(message),
                ...withTrace(meta),
            });
        } else {
            this.child.error(message, withTrace(meta));
        }
    }

    debug(message: string, meta?: object): void {
        this.child.debug(message, withTrace(meta));
    }

    /**
     * Below `debug` - for the noisy stuff (macro/biome parsing traces) you only want when actively
     * digging in.
     */
    verbose(message: string, meta?: object): void {
        this.child.log("verbose", message, withTrace(meta));
    }

    static stringify(value: unknown): string {
        return stringify(value);
    }
}
