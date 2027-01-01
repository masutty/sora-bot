import { expect, test } from "bun:test";
import { plainFormat, redactTokens } from "./logging";

test("webhook and interaction tokens never reach a log, the rest of the URL does", () => {
    const token = "aB3_-".repeat(13);
    expect(redactTokens(`POST https://discord.com/api/v10/webhooks/123/${token}?wait=true`)).toBe(
        "POST https://discord.com/api/v10/webhooks/123/[token]?wait=true",
    );
    expect(redactTokens(`/interactions/123/${token}/callback`)).toBe("/interactions/123/[token]/callback");
    expect(redactTokens("/webhooks/123/messages/456")).toBe("/webhooks/123/messages/456");
});

const entry = (info: object) =>
    (plainFormat.transform({ level: "info", message: "", ...info } as never, {}) as never)[Symbol.for("message")];

test("typed text can't start a log entry of its own, in a message, a value or an error", () => {
    const forged = "hi\n2027-01-01 10:00:00 error [core]: fake\u001b[2J";
    for (const text of [
        entry({ message: forged }),
        entry({ message: "m", value: forged }),
        entry({ message: "m", stack: `Error: ${forged}` }),
    ]) {
        const lines = String(text).split("\n");
        expect(lines.filter((l) => /^\d{4}-\d{2}-\d{2} /.test(l))).toHaveLength(1);
        expect(String(text)).not.toContain("\u001b");
        expect(String(text)).toContain("fake");
    }
});

test("long messages, values and stacks are cut", () => {
    const long = "x".repeat(100_000);
    expect(String(entry({ message: long })).length).toBeLessThan(2_200);
    expect(String(entry({ message: "m", a: long, b: long })).length).toBeLessThan(2_400);
    expect(String(entry({ message: "m", list: Array(5_000).fill("abc") })).length).toBeLessThan(4_200);
    expect(String(entry({ message: "m", stack: long })).length).toBeLessThan(8_200);
});

test("a token is gone before a cut could keep half of it", () => {
    const text = entry({ message: `${"x".repeat(1_960)}webhooks/123/${"aB3_-".repeat(13)}` });
    expect(String(text)).not.toContain("aB3_");
});
