import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { MODULES_BACKFILL } from "./migrate";

test("the backfill never changes: an edit would run again and switch modules on in newer servers", () => {
    expect(createHash("sha256").update(MODULES_BACKFILL.replace(/\r\n/g, "\n")).digest("hex")).toBe(
        "24c4a2285fc1709aeb35b1b248583b28022af98cce5b92b071584a01cb6e4fac",
    );
});
