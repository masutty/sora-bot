import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listLogFiles, pruneLogFiles } from "./log-files";
import { diskTraceSources } from "./trace-lookup";

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "logs-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const write = (name: string, bytes = 10) => writeFile(join(dir, name), "x".repeat(bytes));

test("the parts of a day are read in order, newest first, and the trace lookup finds them", async () => {
    for (const part of ["", ".1", ".2", ".10"]) await write(`combined-2027-01-02.log${part}`);
    await write("combined-2027-01-01.log");
    await write("error-2027-01-02.log");
    await write("notes.txt");
    expect((await listLogFiles(dir)).filter((f) => f.kind === "combined").map((f) => `${f.date}/${f.part}`)).toEqual([
        "2027-01-02/10",
        "2027-01-02/2",
        "2027-01-02/1",
        "2027-01-02/0",
        "2027-01-01/0",
    ]);
    expect(await diskTraceSources(1, dir).logFiles()).toHaveLength(4);
});

test("the oldest files go until the rest fit, never the one being written or a file that isn't a log", async () => {
    await write("notes.txt", 500);
    for (const day of ["01", "02", "03", "04"]) await write(`combined-2027-01-${day}.log`, 100);
    await write("error-2027-01-01.log", 100);
    await pruneLogFiles(dir, { maxBytes: 250, keepSince: "2020-01-01" });
    expect((await readdir(dir)).sort()).toEqual([
        "combined-2027-01-03.log",
        "combined-2027-01-04.log",
        "error-2027-01-01.log",
        "notes.txt",
    ]);
    await pruneLogFiles(dir, { maxBytes: 1, keepSince: "2020-01-01" });
    expect((await readdir(dir)).sort()).toEqual(["combined-2027-01-04.log", "error-2027-01-01.log", "notes.txt"]);
});

test("files from before the retention go whatever their size", async () => {
    await write("combined-2026-12-01.log");
    await write("combined-2027-01-02.log");
    await pruneLogFiles(dir, { maxBytes: 1_000, keepSince: "2026-12-20" });
    expect(await readdir(dir)).toEqual(["combined-2027-01-02.log"]);
});
