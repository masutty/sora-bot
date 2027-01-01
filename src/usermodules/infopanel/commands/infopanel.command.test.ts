import { expect, spyOn, test } from "bun:test";
import type { GuildCommandContext } from "@/define";
import { runImport } from "./infopanel.command";

test("import answers Discord before it downloads, and a failed download is told to the user", async () => {
    const order: string[] = [];
    const fetched = spyOn(globalThis, "fetch").mockImplementation((async () => {
        order.push("fetch");
        throw new Error("timeout");
    }) as unknown as typeof fetch);
    const ctx = {
        raw: { kind: "slash", interaction: { options: { getAttachment: () => ({ size: 10, url: "https://cdn.test/a.json" }) } } },
        defer: async (opts: unknown) => void order.push(`defer ${JSON.stringify(opts)}`),
    } as unknown as GuildCommandContext;
    await expect(runImport(ctx)).rejects.toThrow("I couldn't download the file. Try again.");
    expect(order).toEqual(['defer {"ephemeral":true}', "fetch"]);
    fetched.mockRestore();
});
