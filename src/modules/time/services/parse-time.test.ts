import { describe, expect, test } from "bun:test";
import { type Clock, parseTime, splitTime } from "./parse-time";
import { offsetAt, readZone, toMoment } from "./zone";

const now = Date.UTC(2026, 11, 26, 0, 41, 43);
const none: Clock = { now, zone: null, dateOrder: "dm" };
const sp: Clock = { ...none, zone: "America/Sao_Paulo" };
const iso = (text: string, clock = none) => {
    const time = parseTime(text, clock);
    return time && time !== "zone" ? new Date(time.ms).toISOString().slice(0, 19) : time;
};
const after = (text: string) => {
    const time = parseTime(text, none);
    return time && time !== "zone" ? (time.ms - now) / 1000 : time;
};

test("durations, in every way people write them", () => {
    expect(["", "now"].map(after)).toEqual([0, 0]);
    expect(["+10h", "+10h5m1s", "+1d5h2s", "-2h", "in 4h 10m 3s", "4 hours", "1h30m", "1.5h", "10 min", "2 weeks"].map(after)).toEqual([
        36000, 36301, 104402, -7200, 15003, 14400, 5400, 5400, 600, 1209600,
    ]);
    expect(after("tomorrow")).toBe(86400);
});

test("what is not a time, and what no timestamp can hold", () => {
    for (const bad of ["banana", "10", "3 months", "5hello", "25:00 UTC", "13pm UTC", "31/2 10:00 UTC", "10:00 11:00 UTC", "tomorrow at"])
        expect([bad, parseTime(bad, none)]).toEqual([bad, null]);
    expect(parseTime("9999999w 9999999w 9999999w", none)).toBeNull();
    expect(parseTime("<t:9999999999999>", none)).toBeNull();
});

test("a clock time needs a time zone, typed or saved", () => {
    expect([iso("tomorrow 11:00"), iso("25/12"), iso("11:00")]).toEqual(["zone", "zone", "zone"]);
    expect(iso("11:00 10/10 UTC-3")).toBe("2027-10-10T14:00:00");
    expect(iso("11:00 10/10 utc -3")).toBe("2027-10-10T14:00:00");
    expect(iso("tomorrow 11:00", sp)).toBe("2026-12-26T14:00:00");
    expect(iso("9am 2027-07-01", sp)).toBe("2027-07-01T12:00:00");
    expect(iso("tomorrow at 11:00 UTC", sp)).toBe("2026-12-27T11:00:00");
    expect(iso("<t:1800000000:R>")).toBe("2027-01-15T08:00:00");
});

test("a time that passed means the next one, unless the day was said", () => {
    expect([iso("0:01", sp), iso("23:59", sp)]).toEqual(["2026-12-26T03:01:00", "2026-12-26T02:59:00"]);
    expect(iso("today 10:00", sp)).toBe("2026-12-25T13:00:00");
    expect(iso("1/1/2020 10:00", sp)).toBe("2020-01-01T13:00:00");
});

test("the date order is the person's", () => {
    expect(iso("10/11 0:00 UTC")).toBe("2027-11-10T00:00:00");
    expect(iso("10/11 0:00 UTC", { ...none, dateOrder: "md" })).toBe("2027-10-11T00:00:00");
});

test("offsets without UTC, and cities that changed their name", () => {
    expect(["-3", "+5:30", "- 3"].map(readZone)).toEqual(["UTC-3", "UTC+5:30", "UTC-3"]);
    for (const place of ["Kolkata", "Asia/Kolkata", "Kyiv", "Europe/Kyiv", "Ho Chi Minh", "New York", "Tokyo"]) {
        const zone = readZone(place);
        expect([place, zone === null]).toEqual([place, false]);
        expect(Number.isFinite(offsetAt(zone ?? "", now))).toBe(true);
    }
    for (const bad of ["3", "-99", "Asia/Nowhere", "constructor", "../etc"]) expect([bad, readZone(bad)]).toEqual([bad, null]);
});

test("clocks that change in summer", () => {
    expect(new Date(toMoment(Date.UTC(2027, 6, 1, 9), "Europe/London")).toISOString()).toBe("2027-07-01T08:00:00.000Z");
    expect(offsetAt("America/New_York", Date.UTC(2027, 0, 1)) / 3_600_000).toBe(-5);
    expect(["Sao Paulo", "são paulo", "america/sao_paulo", "utc -3", "UTC+5:30", "UTC+20", "xx"].map(readZone)).toEqual([
        "America/Sao_Paulo",
        "America/Sao_Paulo",
        "America/Sao_Paulo",
        "UTC-3",
        "UTC+5:30",
        null,
        null,
    ]);
});

describe("splitTime", () => {
    const split = (text: string, clock = none) => {
        const found = splitTime(text, clock);
        return found && [found.time === "zone" ? "zone" : (found.time.ms - now) / 1000, found.rest];
    };
    test("takes the longest time and leaves the text as it was", () => {
        expect(split("4h take the cake out")).toEqual([14400, "take the cake out"]);
        expect(split("4h take 10m cake")).toEqual([14400, "take 10m cake"]);
        expect(split('in 4h 10m 3s call "mom"\nand dad')).toEqual([15003, 'call "mom"\nand dad']);
        expect(split("tomorrow at the gym")).toEqual([86400, "at the gym"]);
        expect(split("tomorrow 11:00 dentist")).toEqual(["zone", "dentist"]);
        expect(split("<t:1800000000:R> game night")?.[1]).toBe("game night");
        expect(split("4h")).toEqual([14400, ""]);
    });
    test("nothing when there is no time", () => {
        for (const bad of ["buy bread", "now go", "10 friends", ""]) expect(split(bad)).toBeNull();
    });
});
