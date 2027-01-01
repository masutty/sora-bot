import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Logger } from "@/utils/logging";
import * as badges from "../repository/badges.repository";
import * as flags from "../repository/flags.repository";
import * as users from "../repository/users.repository";
import * as notice from "../services/auto-delete-notice.service";
import * as log from "../services/guild-log.service";
import * as quota from "../services/quota.service";
import { autoDelete, resolveStatus, secondsSinceAutoDeleteClock, shouldAutoDelete, statusWorker } from "./status.worker";

const GAP = 1200;
const IDLE = 1800;
const INACTIVE = 86400;

describe("resolveStatus", () => {
    test("counts idle and inactive from the end of the session", () => {
        expect(resolveStatus(0, GAP, IDLE, INACTIVE)).toBe("active");
        expect(resolveStatus(GAP + IDLE - 1, GAP, IDLE, INACTIVE)).toBe("active");
        expect(resolveStatus(GAP + IDLE, GAP, IDLE, INACTIVE)).toBe("idle");
        expect(resolveStatus(GAP + INACTIVE - 1, GAP, IDLE, INACTIVE)).toBe("idle");
        expect(resolveStatus(GAP + INACTIVE, GAP, IDLE, INACTIVE)).toBe("inactive");
    });
});

describe("shouldAutoDelete", () => {
    test("waits for inactive plus the delete delay, counted from the session end", () => {
        expect(shouldAutoDelete(86400 + 3600, 86400, 3600)).toBe(false);
        expect(shouldAutoDelete(86400 + 3601, 86400, 3600)).toBe(true);
        expect(shouldAutoDelete(86400, 86400, 3600)).toBe(false);
    });
});

describe("secondsSinceAutoDeleteClock", () => {
    const now = Date.parse("2026-11-03T12:00:00Z");
    const THIRTY_DAYS = 30 * 86400;

    test("leaves the value unchanged without a clock", () => {
        expect(secondsSinceAutoDeleteClock(THIRTY_DAYS, null, now)).toBe(THIRTY_DAYS);
    });

    test("caps a long-gone session end at the clock", () => {
        expect(secondsSinceAutoDeleteClock(THIRTY_DAYS, new Date(now - 3600_000), now)).toBe(3600);
    });

    test("keeps the smaller session-end value", () => {
        expect(secondsSinceAutoDeleteClock(60, new Date(now - 3600_000), now)).toBe(60);
    });

    test("does not delete a member whose pause just ended", () => {
        const elapsed = secondsSinceAutoDeleteClock(THIRTY_DAYS, new Date(now), now);
        expect(shouldAutoDelete(elapsed, INACTIVE, 3600)).toBe(false);
    });
});

describe("autoDelete", () => {
    const calls: string[] = [];
    let spies: Array<{ mockRestore(): void }> = [];
    let hardWipe = false;
    let due: { channelId: string | null } | null = null;

    beforeEach(() => {
        calls.length = 0;
        hardWipe = false;
        due = { channelId: "c" };
        const note = (name: string) => async () => {
            calls.push(name);
            return null as never;
        };
        spies = [
            spyOn(users, "checkAutoDelete").mockImplementation(async () => due),
            spyOn(users, "deleteMacroChannelOnly").mockImplementation(note("unlink")),
            spyOn(users, "deleteUserCascade").mockImplementation(note("wipe")),
            spyOn(users, "resetActivityState").mockImplementation(note("reset")),
            spyOn(badges, "grantUserBadge").mockImplementation(note("badge")),
            spyOn(flags, "isFlagEnabled").mockImplementation(async () => hardWipe),
            spyOn(notice, "notifyAutoDelete").mockImplementation(note("notice")),
            spyOn(log, "guildLog").mockImplementation(async (_c, _g, entry) => void calls.push(entry.body)),
        ];
    });
    afterEach(() => {
        for (const spy of spies) spy.mockRestore();
    });

    const member = { id: 1, guild_id: "g", discord_user_id: "u" };
    const config = { session_gap_threshold_s: GAP, inactive_threshold_s: INACTIVE, delete_inactive_after_s: 3600 };
    const bot = (code?: number) =>
        ({
            channels: {
                fetch: async () => ({
                    delete: async () => {
                        calls.push("discord");
                        if (code) throw Object.assign(new Error("no"), { code });
                    },
                }),
            },
        }) as never;

    test("a member who came back since the sweep began loses nothing", async () => {
        due = null;
        await autoDelete(bot(), member, config);
        expect(calls).toEqual([]);
    });

    test("the channel goes first, and the rest happens even when its delete event unlinked them already", async () => {
        await autoDelete(bot(), member, config);
        expect(calls).toEqual(["discord", "unlink", "badge", "reset", "notice"]);
        calls.length = 0;
        hardWipe = true;
        await autoDelete(bot(10003), member, config);
        expect(calls).toEqual(["discord", "wipe", "notice"]);
    });

    test("when Discord refuses, the link stays, the staff are told, and it isn't tried again every tick", async () => {
        due = { channelId: "stuck" };
        await autoDelete(bot(50013), member, config);
        expect(calls).toEqual([
            "discord",
            "<@u> is inactive, but I couldn't delete <#stuck>: I'm missing **Manage Channels** there. I'll keep trying, or you can delete it yourself.",
        ]);
        await autoDelete(bot(), member, config);
        expect(calls).toHaveLength(2);
    });

    test("one member that fails doesn't stop the sweep for the others", async () => {
        const guilds = await import("../repository/guilds.repository");
        const pauses = await import("../services/pause.service");
        const at = new Date();
        const active = (id: number, guild_id: string) =>
            ({
                ...member,
                id,
                guild_id,
                last_activity_at: at,
                activity_grace_until: null,
                current_status: "active",
                paused_at: null,
            }) as never;
        const seen: number[] = [];
        spies.push(
            spyOn(Logger.prototype, "error").mockImplementation(() => {}),
            spyOn(users, "getUsersForStatusSweep").mockResolvedValue([active(11, "bad"), active(12, "g"), active(13, "g")]),
            spyOn(users, "beatStatusHeart").mockResolvedValue(false),
            spyOn(guilds, "getOrCreateGuildConfig").mockImplementation(async (id) => {
                if (id === "bad") throw new Error("no config");
                return { ...config, idle_threshold_s: IDLE } as never;
            }),
            spyOn(quota, "runFixedRewardSweep").mockResolvedValue(undefined),
            spyOn(quota, "evaluateRollingRewards").mockImplementation(async (_c, user) => void seen.push(user.id)),
            spyOn(pauses, "expireDueTimedPauses").mockResolvedValue(undefined as never),
        );
        const cache = new Map([
            ["g", {}],
            ["bad", {}],
        ]);
        await statusWorker.run({ ws: { status: 0 }, guilds: { cache } } as never);
        expect(seen).toEqual([12, 13]);
    });

    test("a tick without a connection, or whose heartbeat fails, deletes nobody", async () => {
        const inactive = {
            ...member,
            last_activity_at: new Date(0),
            activity_grace_until: null,
            current_status: "inactive",
            paused_at: null,
            auto_delete_clock_from: null,
        };
        let beat = async () => false;
        const guilds = await import("../repository/guilds.repository");
        const pauses = await import("../services/pause.service");
        spies.push(
            spyOn(users, "getUsersForStatusSweep").mockResolvedValue([inactive as never]),
            spyOn(users, "beatStatusHeart").mockImplementation(() => beat()),
            spyOn(guilds, "getOrCreateGuildConfig").mockResolvedValue({ ...config, idle_threshold_s: IDLE } as never),
            spyOn(quota, "runFixedRewardSweep").mockResolvedValue(undefined),
            spyOn(quota, "evaluateRollingRewards").mockResolvedValue(undefined),
            spyOn(pauses, "expireDueTimedPauses").mockResolvedValue(undefined as never),
        );
        hardWipe = true;
        const client = (status: number) => ({ ...(bot() as object), ws: { status }, guilds: { cache: new Map([["g", {}]]) } }) as never;
        await statusWorker.run(client(5));
        expect(calls).toEqual([]);
        beat = async () => {
            throw new Error("database down");
        };
        await statusWorker.run(client(0));
        expect(calls).toEqual([]);
        beat = async () => false;
        await statusWorker.run(client(0));
        expect(calls).toContain("wipe");
    });
});
