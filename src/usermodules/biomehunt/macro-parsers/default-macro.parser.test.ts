import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Logger } from "@/utils/logging";
import { getAllBiomes, resetBiomeRegistry, setBiomeRegistry } from "../constants/biomes.constants";
import { DefaultMacroParser } from "./default-macro.parser";
import { JJaramParser } from "./jjaram.parser";
import { MultiscopeParser } from "./multiscope.parser";
import { inspectMessage, parseEvent } from "./webhook-event.parser";

const parser = new DefaultMacroParser("test");

beforeEach(() => {
    setBiomeRegistry([
        ...getAllBiomes(),
        { key: "THERADIANTFOREST", label: "The Radiant Forest", category: "rare", color: 0xbc47ff, enabled: true },
    ]);
});
afterEach(() => resetBiomeRegistry());

test("a one-word biome still matches, with trailing text after it", () => {
    expect(parser.extractBiome({ description: "Biome Started - SINGULARITY Join Server" })).toEqual({
        biome: "SINGULARITY",
        eventType: "started",
    });
});

test("a two-word biome reported with a space matches its space-less key", () => {
    expect(parser.extractBiome({ title: "Biome Ended - SAND STORM" })).toEqual({ biome: "SANDSTORM", eventType: "ended" });
});

test("a three-word biome matches, with or without trailing text", () => {
    expect(parser.extractBiome({ title: "Biome Started - The Radiant Forest" })).toEqual({
        biome: "THERADIANTFOREST",
        eventType: "started",
    });
    expect(parser.extractBiome({ description: "**Biome Started** - THE RADIANT FOREST Join Server" })).toEqual({
        biome: "THERADIANTFOREST",
        eventType: "started",
    });
});

test("J.Jaram's name-first format matches a three-word biome, even with words before it", () => {
    const jjaram = new JJaramParser();
    expect(jjaram.extractBiome({ title: "The Radiant Forest Biome Started" })).toEqual({ biome: "THERADIANTFOREST", eventType: "started" });
    expect(jjaram.extractBiome({ title: "[Macro] Sand Storm Biome Ended" })).toEqual({ biome: "SANDSTORM", eventType: "ended" });
});

test("an apostrophe stays inside the word, so THE NULL'S EXISTENCE is never read as Null", () => {
    const text = { title: "Biome Ended - THE NULL'S EXISTENCE" };
    expect(parser.extractBiome(text)).toEqual({ biome: null, eventType: null });

    setBiomeRegistry([
        ...getAllBiomes(),
        { key: "THENULLSEXISTENCE", label: "The Null's Existence", category: "rare", color: 0, enabled: true },
    ]);
    expect(parser.extractBiome(text)).toEqual({ biome: "THENULLSEXISTENCE", eventType: "ended" });
    expect(parser.extractBiome({ title: "Biome Ended - The Null’s Existence" })).toEqual({
        biome: "THENULLSEXISTENCE",
        eventType: "ended",
    });
});

test("a known biome in the middle of an unknown name doesn't match alone", () => {
    expect(parser.extractBiome({ title: "Biome Started - The Hell Gate" })).toEqual({ biome: null, eventType: null });
    expect(new JJaramParser().extractBiome({ title: "Hell Gate Biome Started" })).toEqual({ biome: null, eventType: null });
});

test("MultiScope's name-first title is parsed from the whole webhook message", () => {
    const parse = (title: string) => parseEvent({ webhookId: "1", embeds: [{ title, footer: { text: "MultiScope | v0.9.9.1-Stable" } }] });

    expect(parse("🌀 WINDY Biome Started")).toMatchObject({ biome: "WINDY", eventType: "started", macroType: "multiscope" });
    expect(parse("🌧️ RAINY Biome Ended")).toMatchObject({ biome: "RAINY", eventType: "ended" });
    expect(parse("📊 Status Update: MultiScope Started")).toBeNull();
});

test("MultiScope still matches the anchor-first format", () => {
    expect(new MultiscopeParser().extractBiome({ title: "Biome Started - SAND STORM" })).toEqual({
        biome: "SANDSTORM",
        eventType: "started",
    });
});

test("MultiScope's name-first title with trailing text falls through to the name-first pattern", () => {
    expect(new MultiscopeParser().extractBiome({ title: "🌀 WINDY Biome Started at 9:28" })).toEqual({
        biome: "WINDY",
        eventType: "started",
    });
});

test("an unknown name still reports no biome", () => {
    expect(parser.extractBiome({ title: "Biome Started - Not A Real Biome" })).toEqual({ biome: null, eventType: null });
});

test("a Coteab merchant embed is a merchant report with no biome", () => {
    const arrival = "> ## Mari has arrived!\n> ### [Join Server](https://www.roblox.com/share?code=abc&type=Server)";
    const message = {
        webhookId: "1",
        embeds: [
            {
                description: arrival,
                footer: { text: "Coteab Macro v2.2.1" },
                thumbnail: { url: "https://i.postimg.cc/RZh2pw0j/mari.png" },
                fields: [
                    { name: "Detected Merchant Items", value: "No items detected" },
                    { name: "Detection Source", value: "LOGS" },
                ],
            },
        ],
    };
    expect(inspectMessage(message).checkpoint?.kind).toBe("merchant");
    expect(parseEvent(message)).toBeNull();
    // The arrival line alone is enough.
    expect(inspectMessage({ webhookId: "1", embeds: [{ description: arrival }] }).checkpoint?.kind).toBe("merchant");
});

const fishsol = (biome: string) => ({
    webhookId: "1",
    embeds: [
        {
            description: `> ### Biome Started - ${biome}\n> ### [Join Server](https://www.roblox.com/share?code=abc&type=Server)`,
            footer: { text: "FishSol v2.1" },
            thumbnail: { url: `https://purestellenium.github.io/biome_thumb/${biome}.png` },
        },
    ],
});

test("a FishSol find is read by its own parser", () => {
    expect(inspectMessage(fishsol("WINDY"))).toMatchObject({
        parserId: "fishsol",
        event: { biome: "WINDY", eventType: "started", serverLink: "https://www.roblox.com/share?code=abc&type=Server" },
        checkpoint: null,
    });
});

test("the Normal biome is a checkpoint, never a find", () => {
    expect(inspectMessage(fishsol("NORMAL"))).toMatchObject({
        event: null,
        checkpoint: { kind: "normal", biome: "NORMAL", eventType: "started" },
    });
});

test("event biomes with Japanese names match, in both name orders", () => {
    const names = ["うっせぇわ", "唱", "踊", "ビバリウム", "モンストロ"];
    setBiomeRegistry([
        ...getAllBiomes(),
        ...names.map((name) => ({ key: name, label: name, category: "event" as const, color: 0xffffff, enabled: true })),
    ]);
    const jjaram = new JJaramParser();
    for (const name of names) {
        expect(parser.extractBiome({ title: `Biome Started - ${name}` })).toEqual({ biome: name, eventType: "started" });
        expect(parser.extractBiome({ description: `**Biome Ended** - ${name} Join Server` })).toEqual({ biome: name, eventType: "ended" });
        expect(jjaram.extractBiome({ title: `${name} Biome Started` })).toEqual({ biome: name, eventType: "started" });
    }
});

test("an unknown Japanese biome is reported by its name, not dropped", () => {
    const steps: Parameters<typeof parser.extractBiome>[1] = [];
    expect(parser.extractBiome({ title: "Biome Started - 未知" }, steps)).toEqual({ biome: null, eventType: null });
    expect(steps).toContainEqual(expect.objectContaining({ outcome: "unknown-biome", biome: "未知" }));
});

test("the longest texts Discord allows parse fast", () => {
    for (const text of [
        "a".repeat(4096),
        "é".repeat(4096),
        "[".repeat(4096),
        "[a](".repeat(1024),
        "a-".repeat(2048),
        "a b ".repeat(1024),
    ]) {
        const start = performance.now();
        new JJaramParser().extractBiome({ description: text });
        expect(performance.now() - start).toBeLessThan(60);
    }
});

test("an unknown macro is logged once per channel per hour, and clipped", () => {
    const warn = spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const clock = spyOn(Date, "now");
    const send = (channelId: string, at: number) => {
        clock.mockReturnValue(at);
        parseEvent({
            webhookId: "1",
            channelId,
            embeds: [{ title: "x".repeat(250), description: "y\n".repeat(900) }],
            components: [],
        } as never);
    };
    try {
        const t0 = 1_700_000_000_000;
        for (const [channel, at] of [
            ["c1", t0],
            ["c1", t0 + 1],
            ["c2", t0 + 2],
            ["c1", t0 + 3_600_000],
        ] as const)
            send(channel, at);
        const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("unknown macro"));
        expect(lines).toHaveLength(3);
        for (const line of lines) expect(line.length).toBeLessThan(300);
    } finally {
        warn.mockRestore();
        clock.mockRestore();
    }
});
