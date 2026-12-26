import { expect, test } from "bun:test";
import { type GuildCommandContext, UserFacingError } from "@/define";
import setprefix from "./setprefix.command";

const run = async (prefix: string | null) => {
    const calls: string[] = [];
    const ctx = {
        args: { getString: () => prefix },
        replyUsage: async () => void calls.push("usage"),
        reply: async () => void calls.push("reply"),
    } as unknown as GuildCommandContext;
    await (setprefix.run as (ctx: GuildCommandContext) => Promise<void>)(ctx);
    return calls;
};

test("without a prefix it shows how to use it", async () => {
    expect(await run(null)).toEqual(["usage"]);
    expect(await run("  ")).toEqual(["usage"]);
});

test("a prefix that can't work is refused in the bot's error message", async () => {
    for (const bad of ["toolong", "a b"]) await expect(run(bad)).rejects.toThrow(UserFacingError);
});
