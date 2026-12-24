import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { config } from "@/config";
import { Logger } from "@/utils/logging";
import { sendPrefixNotice } from "./prefix-notice";

const prefix = config.bot.defaultPrefix;
let logWarn: ReturnType<typeof spyOn>;
beforeEach(() => {
    logWarn = spyOn(Logger.prototype, "warn").mockImplementation(() => {});
});
afterEach(() => logWarn.mockRestore());

function setup(claimed = false) {
    const sent: string[] = [];
    let claims = 0;
    const deps = {
        settled: new Set<string>(),
        claim: async () => {
            claims++;
            const first = !claimed;
            claimed = true;
            return first;
        },
    };
    const call = (over: Partial<Parameters<typeof sendPrefixNotice>[0]> = {}) =>
        sendPrefixNotice(
            { guildId: "g", prefix, command: "help", send: async (p) => void sent.push(JSON.stringify(p.components)), ...over },
            deps,
        );
    return { call, sent, claims: () => claims };
}

test("two commands at once send it once", async () => {
    const { call, sent, claims } = setup();
    await Promise.all([call(), call()]);
    await call();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(
        `My prefix here is \`${prefix}\`. If it clashes with another bot, an admin can change it with \`/setprefix\`.`,
    );
    expect(claims()).toBe(1);
});

test("a server already told, in an earlier process, isn't told again", async () => {
    const { call, sent } = setup(true);
    await call();
    expect(sent).toEqual([]);
});

test("a custom prefix or setprefix itself sends nothing and claims nothing", async () => {
    const { call, sent, claims } = setup();
    await call({ prefix: `${prefix}s` });
    await call({ command: "setprefix" });
    expect(sent).toEqual([]);
    expect(claims()).toBe(0);
});

test("a channel that refuses the message doesn't break the command", async () => {
    const { call } = setup();
    await call({
        send: async () => {
            throw new Error("Missing Permissions");
        },
    });
    expect(logWarn).toHaveBeenCalledTimes(1);
});
