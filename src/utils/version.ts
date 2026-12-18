/**
 * Which build is running - the commit the Docker build stamped into `version.txt`, so a deploy can
 * be confirmed from Discord (`!bot status`). Read once and cached.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface BuildInfo {
    /** `package.json` version. */
    version: string;
    /** Short commit hash - null when the build had no git history and no `GIT_SHA`. */
    commit: string | null;
    /** The git tag this build is on or after (`v1.2.0`) - null when the repository has no tag. */
    tag: string | null;
    /** Commits since that tag (0 on the tag itself) - null without a tag. */
    commitsSinceTag: number | null;
    subject: string | null;
    committedAt: Date | null;
    /** When this process started. */
    startedAt: Date;
}

/**
 * `version.txt` is short hash, ISO commit date, `git describe --tags --long --always`, subject.
 * The describe line is `v1.2.0-3-g38069fd` (tag, commits since it) or a bare hash when there is no tag.
 * An older stamp without that line goes straight to the subject. Anything else = unknown.
 */
export function parseVersionFile(text: string): Pick<BuildInfo, "commit" | "tag" | "commitsSinceTag" | "subject" | "committedAt"> {
    const [commit, date, ...rest] = text.split(/\r?\n/);
    const committedAt = date ? new Date(date) : null;
    const described = /^(.+)-(\d+)-g[0-9a-f]+$/.exec(rest[0]?.trim() ?? "");
    const hasDescribe = described !== null || /^[0-9a-f]{4,40}$/.test(rest[0]?.trim() ?? "");
    const subject = hasDescribe ? rest.slice(1) : rest;
    return {
        commit: commit?.trim() || null,
        tag: described?.[1] ?? null,
        commitsSinceTag: described ? Number(described[2]) : null,
        subject: subject.join("\n").trim() || null,
        committedAt: committedAt && !Number.isNaN(committedAt.getTime()) ? committedAt : null,
    };
}

function readPackageVersion(root: string): string {
    try {
        return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0";
    } catch {
        return "0.0.0";
    }
}

/** Outside Docker (local dev), ask git directly. */
function readGit(root: string): string | null {
    const git = (...args: string[]) => {
        const res = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
        return res.exitCode === 0 ? res.stdout.toString().trim() : null;
    };
    try {
        const head = git("log", "-1", "--format=%h%n%cI");
        const described = git("describe", "--tags", "--long", "--always");
        const subject = git("log", "-1", "--format=%s");
        return head && described && subject !== null ? `${head}\n${described}\n${subject}` : null;
    } catch {
        return null;
    }
}

/**
 * `v1.2.0-003-38069fd`: the tag (or the `package.json` version when there is no tag), commits since it
 * (three digits at least) and the short hash. Missing parts are left out.
 */
export function versionLabel({
    version,
    tag,
    commitsSinceTag,
    commit,
}: Pick<BuildInfo, "version" | "tag" | "commitsSinceTag" | "commit">): string {
    const since = tag !== null && commitsSinceTag !== null ? [String(commitsSinceTag).padStart(3, "0")] : [];
    return [`v${(tag ?? version).replace(/^v/i, "")}`, ...since, ...(commit ? [commit] : [])].join("-");
}

let cached: BuildInfo | null = null;

export function getBuildInfo(root = process.cwd()): BuildInfo {
    if (cached) return cached;
    const file = join(root, "version.txt");
    const stamp = existsSync(file) ? readFileSync(file, "utf8") : (readGit(root) ?? process.env.GIT_SHA ?? "");
    cached = {
        version: readPackageVersion(root),
        ...parseVersionFile(stamp),
        startedAt: new Date(Date.now() - process.uptime() * 1000),
    };
    return cached;
}
