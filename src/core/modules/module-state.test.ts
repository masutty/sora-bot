import { afterEach, beforeEach, expect, test } from "bun:test";
import { cacheModule, isCommandEnabled, isModuleEnabled, isModuleRunning, registerToggle, setCachedModules } from "./module-state";

beforeEach(() => {
    registerToggle("t-on", { default: true, keepsRunning: true });
    registerToggle("t-off", { default: false });
});
afterEach(() => {
    registerToggle("t-on", undefined);
    registerToggle("t-off", undefined);
    setCachedModules([]);
});

test("a server that never chose gets each cog's default", () => {
    expect(isModuleEnabled("g", "t-on")).toBe(true);
    expect(isModuleEnabled("g", "t-off")).toBe(false);
});

test("a choice wins over the default, in that server only", () => {
    setCachedModules([{ guild_id: "g", module: "t-off", enabled: true }]);
    cacheModule("g", "t-on", false);
    expect(isModuleEnabled("g", "t-off")).toBe(true);
    expect(isModuleEnabled("g", "t-on")).toBe(false);
    expect(isModuleEnabled("other", "t-off")).toBe(false);
    expect(isModuleEnabled("other", "t-on")).toBe(true);
});

test("a cog without a toggle, and any cog in a DM, is on", () => {
    expect(isModuleEnabled("g", "core")).toBe(true);
    expect(isModuleEnabled(null, "t-off")).toBe(true);
});

test("keepsRunning hides the commands but keeps events and buttons", () => {
    cacheModule("g", "t-on", false);
    expect(isModuleRunning("g", "t-on")).toBe(true);
    expect(isCommandEnabled({ cog: "t-on" }, "g")).toBe(false);
    expect(isModuleRunning("g", "t-off")).toBe(false);
});

test("bot owners' commands ignore the switch", () => {
    expect(isCommandEnabled({ cog: "t-off", botOwnerOnly: true }, "g")).toBe(true);
    expect(isCommandEnabled({ cog: "t-off" }, "g")).toBe(false);
});
