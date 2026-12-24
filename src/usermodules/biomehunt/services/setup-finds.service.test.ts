import { expect, test } from "bun:test";
import { changedTargets, type FindGroup, groupStatus, planFinds } from "./setup-finds.service";

const rare: FindGroup = { key: "rare", targets: ["A", "B"] };
const rest: FindGroup = { key: "rest", targets: ["C"] };
const f = (biome: string, channel_id: string, role_id: string | null = null) => ({ biome, channel_id, role_id });

test("group status: none, one, some and several", () => {
    expect(groupStatus(rare, [], [])).toEqual({ kind: "none" });
    expect(groupStatus(rare, [f("A", "1")], [])).toEqual({ kind: "some" });
    expect(groupStatus(rare, [f("A", "1"), f("B", "1")], [])).toEqual({ kind: "one", channelId: "1" });
    expect(groupStatus(rare, [f("A", "1"), f("B", "2")], [])).toEqual({ kind: "several" });
});

test("only picked groups write, and stored pings are kept", () => {
    const plan = planFinds([rare, rest], { rare: "9" }, [f("A", "1", "r1"), f("B", "1"), f("C", "1")], []);
    expect(plan.writes).toEqual([
        { biome: "A", channelId: "9", roleId: "r1" },
        { biome: "B", channelId: "9", roleId: null },
    ]);
    expect(plan.overwrites).toEqual([]);
});

test("moving posts the select didn't show is listed", () => {
    const plan = planFinds([rare], { rare: "9" }, [f("A", "1"), f("B", "9")], []);
    expect(plan.writes).toHaveLength(1);
    expect(plan.overwrites).toEqual([{ biome: "A", channelId: "1" }]);
});

test("a customized biome keeps its own channel, unless the whole group was customized", () => {
    const forwards = [f("A", "own"), f("B", "1")];
    expect(groupStatus(rare, forwards, ["A"])).toEqual({ kind: "one", channelId: "1" });
    expect(planFinds([rare], { rare: "9" }, forwards, ["A"])).toEqual({
        writes: [{ biome: "B", channelId: "9", roleId: null }],
        overwrites: [],
    });
    const all = planFinds([rare], { rare: "9" }, forwards, ["A", "B"]);
    expect(all.writes).toHaveLength(2);
    expect(all.overwrites).toHaveLength(2);
});

test("changedTargets sees channel, ping, added and removed", () => {
    const before = [f("A", "1"), f("B", "1"), f("C", "1"), f("D", "1")];
    const after = [f("A", "2"), f("B", "1", "r"), f("D", "1"), f("E", "1")];
    expect(changedTargets(before, after).sort()).toEqual(["A", "B", "C", "E"]);
});
