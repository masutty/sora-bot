import { expect, test } from "bun:test";
import { getBuildInfo, parseVersionFile, versionLabel } from "./version";

test("reads hash, date and subject from version.txt", () => {
    expect(parseVersionFile("38069fd\n2026-10-24T10:30:00-03:00\nfeat(biomehunt): allow shop prices\n")).toEqual({
        commit: "38069fd",
        tag: null,
        commitsSinceTag: null,
        subject: "feat(biomehunt): allow shop prices",
        committedAt: new Date("2026-10-24T13:30:00Z"),
    });
});

test("a GIT_SHA-only stamp keeps the hash and nothing else", () => {
    expect(parseVersionFile("38069fd\n")).toEqual({
        commit: "38069fd",
        tag: null,
        commitsSinceTag: null,
        subject: null,
        committedAt: null,
    });
});

test("an empty or garbled stamp is an unknown commit", () => {
    expect(parseVersionFile("")).toEqual({ commit: null, tag: null, commitsSinceTag: null, subject: null, committedAt: null });
    expect(parseVersionFile("\nnot a date\n").committedAt).toBeNull();
});

test("the running build has a version and a start time in the past", () => {
    const info = getBuildInfo();
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(info.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
});

test("reads the tag and the commits since it from the describe line", () => {
    const stamp = "38069fd\n2026-10-24T10:30:00-03:00\nv1.2.0-3-g38069fd\nfeat: x\n";
    expect(parseVersionFile(stamp)).toMatchObject({ tag: "v1.2.0", commitsSinceTag: 3, subject: "feat: x" });
});

test("a describe line with no tag is just the hash", () => {
    const info = parseVersionFile("38069fd\n2026-10-24T10:30:00-03:00\n38069fd\nfeat: x\n");
    expect(info).toMatchObject({ tag: null, commitsSinceTag: null, subject: "feat: x" });
});

test("the label is tag, padded commits since it and hash, and falls back to the package version", () => {
    const label = (tag: string | null, commitsSinceTag: number | null, commit: string | null) =>
        versionLabel({ version: "1.0.0", tag, commitsSinceTag, commit });
    expect(label("v1.2.0", 0, "38069fd")).toBe("v1.2.0-000-38069fd");
    expect(label("v1.2.0", 12, "38069fd")).toBe("v1.2.0-012-38069fd");
    expect(label("1.2.0", 1, "38069fd")).toBe("v1.2.0-001-38069fd");
    expect(label(null, null, "38069fd")).toBe("v1.0.0-38069fd");
    expect(label(null, null, null)).toBe("v1.0.0");
});
