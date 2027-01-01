import { expect, test } from "bun:test";
import type { GuildMember } from "discord.js";
import { createFakeViewTransport, defineView, type ViewPayload } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { getAwardableBadges } from "../constants/badges.constants";
import type { PauseRow } from "../repository/pauses.repository";
import type { ResetTotals } from "../services/member.service";
import { buildMemberQuality } from "../services/member-quality.service";
import { type ActivitySessionRow, type MemberLogRow, type NetworkPostRow, type RareFind, type UserRow, VoteStatus } from "../types";
import { linkChannelView } from "./link-channel.view";
import { qualityEventText } from "./member-admin.screens";
import { type MemberAdminDeps, type MemberAdminSnapshot, memberAdminView } from "./member-admin.view";
import type { ProfileData } from "./stats-builders";

const OWNER = "owner";

type Json = {
    custom_id?: string;
    label?: string;
    disabled?: boolean;
    content?: string;
    components?: Json[];
    accessory?: Json;
    options?: Array<{ label: string; description?: string; value: string }>;
    max_values?: number;
    min_values?: number;
};

function flatten(payload: ViewPayload): Json[] {
    const out: Json[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) {
            for (const child of json) walk(child);
            return;
        }
        const obj = json as Json;
        out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}

const text = (payload: ViewPayload) =>
    flatten(payload)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");
const labels = (payload: ViewPayload) => flatten(payload).flatMap((c) => (c.label ? [c.label] : []));
const comp = (payload: ViewPayload, key: string): Json => {
    const found = flatten(payload).find((c) => c.custom_id?.endsWith(`:${key}`));
    if (!found) throw new Error(`No component "${key}"`);
    return found;
};

const member = {
    id: "u1",
    guild: { id: "g1" },
    user: { username: "truebnuy" },
    displayAvatarURL: () => "https://example.com/a.png",
} as unknown as GuildMember;

const user = (over: Partial<UserRow> = {}): UserRow => ({
    id: 1,
    guild_id: "g1",
    discord_user_id: "u1",
    current_status: "idle",
    last_activity_at: null,
    activity_grace_until: null,
    activity_grace_biome: null,
    paused_at: null,
    auto_delete_clock_from: null,
    created_at: new Date("2026-09-03T00:00:00Z"),
    seeds: 1240,
    xp: 6340,
    flower: null,
    webhook_regenerated_at: null,
    left_at: null,
    ...over,
});

const sessions = (count: number): ActivitySessionRow[] =>
    Array.from({ length: count }, (_, i) => ({
        id: 4821 - i,
        user_id: 1,
        started_at: new Date("2026-10-18T05:02:00Z"),
        ended_at: new Date("2026-10-18T07:15:00Z"),
        duration_seconds: 7980,
        counted: true,
    }));

const profile = (over: Partial<ProfileData> = {}): ProfileData => ({
    user: user(),
    activeSeconds: 0,
    activeSecondsToday: 0,
    quotaDayStart: new Date(),
    quotaDayEnd: new Date(),
    biomes: [{ biome: "GLITCHED", count: 2 }],
    channelId: "c1",
    flower: null,
    quotaSummaryLines: [],
    badges: [{ user_id: 1, badge: "GLITCHED", awarded_at: new Date("2026-10-15T00:00:00Z") }],
    sessions: sessions(12),
    rareFinds: [],
    flowersEnabled: false,
    economyEnabled: true,
    ...over,
});

const snapshot = (over: Partial<MemberAdminSnapshot> = {}): MemberAdminSnapshot => ({
    data: profile(),
    channel: { channelId: "c1", createdAt: new Date("2026-09-03T00:00:00Z"), webhookWorking: true },
    autoDelete: true,
    deleteAfterS: 48 * 3600,
    sessionTotal: 12,
    badgeRoles: { GLITCHED: "r1" },
    quality: buildMemberQuality([], [], []),
    pause: null,
    ...over,
});

const PREVIEW: ResetTotals = { sessions: 38, finds: 22, badges: 3, seeds: 1240, xp: 6340 };

function fakeDeps(world: {
    pauseReply?: string;
    snap: MemberAdminSnapshot;
    preview?: ResetTotals;
    canAssign?: boolean;
    present?: boolean;
}) {
    const calls: unknown[][] = [];
    const rec =
        <T>(name: string, ret?: T) =>
        async (...args: unknown[]) => {
            calls.push([name, ...args]);
            return ret as T;
        };
    const deps: MemberAdminDeps = {
        load: async () => structuredClone(world.snap),
        pause: rec("pause", world.pauseReply ?? "Paused."),
        unpause: rec("unpause"),
        grant: rec("grant"),
        setup: rec("setup", "Setup complete."),
        linkChannel: () =>
            linkChannelView({
                scan: async (channelId) => ({
                    channelId,
                    missing: [],
                    webhooks: [{ id: "w", name: "Macro", createdAt: new Date(0), url: null }],
                    webhookId: "w",
                    suggestedMemberId: null,
                    linkedTo: null,
                    linkedForeign: false,
                }),
                currentChannel: async () => null,
                currentWebhook: async () => "ours" as const,
                link: async (request) => {
                    calls.push(["link", request]);
                    return {
                        channelId: request.channelId,
                        memberId: request.memberId,
                        foreign: false,
                        webhook: "notSent",
                        url: "https://hook",
                        oldFailed: null,
                        noAccess: false,
                    };
                },
            }),
        stillInGuild: async () => world.present ?? true,
        unlink: rec("unlink"),
        unlinkChannel: rec("unlinkChannel"),
        resetPreview: async () => world.preview ?? PREVIEW,
        reset: rec("reset", PREVIEW),
        deleteEverything: rec("deleteEverything"),
        adjustBiome: rec("adjustBiome"),
        setBiomeCount: rec("setBiomeCount"),
        giveBadge: rec("giveBadge"),
        takeBadge: rec("takeBadge"),
        canAssignRole: () => world.canAssign ?? true,
        sessionTotal: async () => 38,
        deleteSessions: rec("deleteSessions", 2),
        clearSessions: rec("clearSessions", 38),
        review: () =>
            defineView<{ id: string }, void, { id: string; guildId: string; viewerId: string }>({
                name: "test.review",
                initial: (input) => {
                    calls.push(["review", input.id, input.guildId, input.viewerId]);
                    return { id: input.id };
                },
                render: (s, kit) => ({ components: [kit.row(kit.button("back", (b) => b.setLabel(`Back from ${s.id}`)))] }),
                on: { back: (c) => c.done() },
            }) as never,
    };
    return { deps, calls };
}

async function open(snap: MemberAdminSnapshot = snapshot(), extra: { preview?: ResetTotals; canAssign?: boolean; present?: boolean } = {}) {
    const world = { snap, ...extra };
    const { deps, calls } = fakeDeps(world);
    const fake = createFakeViewTransport();
    void fake.run(memberAdminView(member, deps), undefined, OWNER);
    await fake.flush();
    return { fake, calls, world };
}

type Fake = Awaited<ReturnType<typeof open>>["fake"];

async function submitForm(fake: Fake, key: string, values: Record<string, string>) {
    const ack = fake.modalSubmit(OWNER);
    fake.modalResult = async () => ({ values, ack });
    await fake.emit(fake.click(key, OWNER));
}

test("profile tab shows the Admin box", async () => {
    const { fake } = await open();
    const t = text(fake.lastPayload());
    expect(t).toContain("`truebnuy`'s Profile");
    expect(t).toContain("**Admin**");
    expect(t).toContain("**Macro channel**\n<#c1>, webhook working");
    expect(t).toContain("**Auto-delete**\nDeletes the channel 48h after they go inactive.");
    expect(t).toContain("**Seeds & XP**\n`1,240 🌱`, `6,340 XP`");
    expect(t).toContain("**Danger zone**\nReset or delete this member's data.");
    expect(labels(fake.lastPayload())).toEqual(
        expect.arrayContaining(["Manage", "Pause", "Adjust", "Open", "Profile", "Biomes", "Badges", "Sessions"]),
    );
    expect(labels(fake.lastPayload())).not.toContain("Quotas");
});

test("the pause row stays with AUTO_DELETE_ENABLED off, and Pause opens the modal", async () => {
    const { fake } = await open(snapshot({ autoDelete: false }));
    expect(text(fake.lastPayload())).not.toContain("Auto-delete");
    expect(text(fake.lastPayload())).toContain("**Pause**");
    expect(labels(fake.lastPayload())).toContain("Pause");
    await fake.emit(fake.click("pause", OWNER));
    expect(fake.modals.at(-1)?.spec.fields.map((f) => f.key)).toEqual(["message"]);
});

const activePause = (over: Partial<PauseRow> = {}): PauseRow => ({
    id: 5,
    user_id: 1,
    kind: "forced",
    message: "Back soon",
    by_discord_id: "admin1",
    counts: false,
    notify: "now",
    until: { kind: "interaction" },
    notice_sent_at: null,
    dismissable: true,
    notice_channel_id: null,
    notice_message_id: null,
    reminder_sent_at: null,
    started_at: new Date("2026-10-20T10:00:00Z"),
    ended_at: null,
    ended_reason: null,
    ...over,
});

test("the Pause button opens a modal with one message field", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("pause", OWNER));
    const fields = fake.modals.at(-1)?.spec.fields ?? [];
    expect(fields.map((f) => f.key)).toEqual(["message"]);
});

test("a dismissed pause modal does nothing", async () => {
    const { fake, calls } = await open();
    fake.modalResult = async () => null;
    await fake.emit(fake.click("pause", OWNER));
    expect(calls).toEqual([]);
});

test("a submitted pause message pauses with the command defaults", async () => {
    const world = { snap: snapshot() };
    const { deps, calls } = fakeDeps(world);
    const fake = createFakeViewTransport();
    void fake.run(memberAdminView(member, deps), undefined, OWNER);
    await fake.flush();
    world.snap = snapshot({ pause: activePause(), data: profile({ user: user({ paused_at: new Date() }) }) });
    await submitForm(fake, "pause", { message: "  Back soon  " });
    expect(calls).toEqual([["pause", "Back soon"]]);
    expect(text(fake.lastPayload())).toContain("**Paused** by <@admin1> <t:1792490400:R>");
    expect(labels(fake.lastPayload())).toContain("Resume");
});

test("a pause whose Notice failed tells the admin", async () => {
    const world = { snap: snapshot(), pauseReply: "<@u1> is paused. Notice could not be sent." };
    const { deps } = fakeDeps(world);
    const fake = createFakeViewTransport();
    void fake.run(memberAdminView(member, deps), undefined, OWNER);
    await fake.flush();
    await submitForm(fake, "pause", { message: "Back soon" });
    expect(fake.notifies.at(-1)?.content).toContain("Notice could not be sent");
});

test("a blank pause message is refused", async () => {
    const { fake, calls } = await open();
    await submitForm(fake, "pause", { message: "   " });
    expect(calls).toEqual([]);
    expect(fake.notifies.at(-1)?.content).toContain("message");
});

test("Resume unpauses", async () => {
    const { fake, calls } = await open(snapshot({ pause: activePause() }));
    await fake.emit(fake.click("resume", OWNER));
    expect(calls).toEqual([["unpause"]]);
});

test("the pause row works while auto-delete is off, and names no one for a migrated pause", async () => {
    const { fake } = await open(snapshot({ autoDelete: false, pause: activePause({ by_discord_id: null }) }));
    expect(text(fake.lastPayload())).toContain("**Paused** <t:1792490400:R>");
    expect(labels(fake.lastPayload())).toContain("Resume");
});

test('adjust form refuses "abc"', async () => {
    const { fake, calls } = await open();
    await submitForm(fake, "adjust", { seeds: "abc", xp: "" });
    const spec = fake.modals.at(-1)?.spec;
    expect(spec?.fields.map((f) => f.label)).toEqual(["Seeds to add (now 1,240)", "XP to add (now 6,340)"]);
    expect(fake.notifies.at(-1)?.content).toContain("Seeds to add isn't a whole number");
    expect(calls).toEqual([]);
});

test("adjust form grants the amounts", async () => {
    const { fake, calls } = await open();
    await submitForm(fake, "adjust", { seeds: "-200", xp: "" });
    expect(calls).toEqual([["grant", -200, 0]]);
});

test("recreate asks DM or not, and cancel does nothing", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("manage", OWNER));
    expect(text(fake.lastPayload())).toContain("- Webhook: working");
    await fake.emit(fake.click("recreate", OWNER));
    expect(labels(fake.lastPayload())).toEqual(["Recreate and DM them", "Recreate only", "Cancel"]);
    await fake.emit(fake.click("cancel", OWNER));
    expect(calls).toEqual([]);

    await fake.emit(fake.click("manage", OWNER));
    await fake.emit(fake.click("recreate", OWNER));
    await fake.emit(fake.click("dm", OWNER));
    expect(calls).toEqual([["setup", true]]);
    expect(fake.notifies.at(-1)?.content).toBe("Setup complete.");
});

test("a channel can be unlinked without deleting it, after a confirm", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("manage", OWNER));
    await fake.emit(fake.click("unlinkChannel", OWNER));
    expect(calls).toEqual([]);
    expect(text(fake.lastPayload())).toContain("The channel, its webhook and their data all stay, and they can still see the channel.");
    await fake.emit(fake.click("no", OWNER));
    expect(calls).toEqual([]);
    await fake.emit(fake.click("unlinkChannel", OWNER));
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toEqual([["unlinkChannel"]]);
});

test("existing channel: picking it asks about the new webhook, then links it", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("manage", OWNER));
    await fake.emit(fake.click("existing", OWNER));
    await fake.emit(fake.click("existingChannel", OWNER, ["c9"]));
    await fake.emit(fake.click("createOnly", OWNER));
    expect(calls).toEqual([["link", { channelId: "c9", memberId: "u1", webhook: { use: "new", dm: false }, move: null }]]);
    expect(text(fake.lastPayload())).toContain("✅ <#c9> is now <@u1>'s macro channel. They can get the new webhook with `/webhook`.");
    await fake.emit(fake.click("back", OWNER));
    expect(labels(fake.lastPayload())).toContain("Profile");
});

test("no-profile screen has the three setup buttons", async () => {
    const { fake, calls } = await open(snapshot({ data: null, channel: null }));
    const t = text(fake.lastPayload());
    expect(t).toContain("`truebnuy` has no profile");
    expect(labels(fake.lastPayload())).toEqual(["Set up and DM them", "Set up only", "Use an existing channel", "Close"]);
    await fake.emit(fake.click("setupOnly", OWNER));
    expect(calls).toEqual([["setup", false]]);
});

test("biomes tab lists counts in a select; the editor changes counts", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("tab:biomes", OWNER));
    const select = comp(fake.lastPayload(), "pickBiome");
    expect(select.options?.[0]).toMatchObject({ label: "Glitched", value: "GLITCHED" });
    expect(select.options?.[0]?.description).toContain("2 found");
    expect(select.options?.some((o) => o.description?.includes("none yet"))).toBe(true);

    await fake.emit(fake.click("pickBiome", OWNER, ["GLITCHED"]));
    expect(text(fake.lastPayload())).toContain("Found `2` times");
    expect(text(fake.lastPayload())).toContain("Changes here don't give Seeds, XP or badges.");
    await fake.emit(fake.click("biomeInc", OWNER));
    await fake.emit(fake.click("biomeDec", OWNER));
    await submitForm(fake, "biomeSet", { count: "5" });
    await submitForm(fake, "biomeSet", { count: "x" });
    expect(calls).toEqual([
        ["adjustBiome", "GLITCHED", 1],
        ["adjustBiome", "GLITCHED", -1],
        ["setBiomeCount", "GLITCHED", 5],
    ]);

    await fake.emit(fake.click("back", OWNER));
    expect(comp(fake.lastPayload(), "pickBiome")).toBeDefined();
});

test("remove all confirm has the badge note", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("tab:biomes", OWNER));
    await fake.emit(fake.click("pickBiome", OWNER, ["GLITCHED"]));
    await fake.emit(fake.click("biomeClear", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("Remove all 2 Glitched finds?");
    expect(t).toContain("-# The Glitched badge stays. To take it too, use the Badges tab.");
    expect(calls).toEqual([]);
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toEqual([["setBiomeCount", "GLITCHED", 0]]);
});

test("take asks first, give doesn't", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("tab:badges", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain(`1 of ${getAwardableBadges().length} earned.`);
    expect(labels(fake.lastPayload()).filter((l) => l === "Take" || l === "Give")).toHaveLength(Math.min(5, getAwardableBadges().length));

    const slot = (label: string) =>
        flatten(fake.lastPayload())
            .find((c) => c.label === label)
            ?.custom_id?.split(":")
            .slice(-2)
            .join(":") as string;

    await fake.emit(fake.click(slot("Give"), OWNER));
    expect(calls).toEqual([["giveBadge", expect.any(String)]]);

    calls.length = 0;
    await fake.emit(fake.click(slot("Take"), OWNER));
    expect(calls).toEqual([]);
    expect(text(fake.lastPayload())).toContain("Take this badge?");
    expect(text(fake.lastPayload())).toContain("They also lose the <@&r1> role.");
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toEqual([["takeBadge", "GLITCHED"]]);
});

test("delete sessions confirm has the quota note", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("tab:sessions", OWNER));
    const select = comp(fake.lastPayload(), "deleteSessions");
    expect(select.min_values).toBe(1);
    expect(select.max_values).toBe(10);
    expect(select.options?.[0]).toMatchObject({ label: "#4821, 2h 13m", description: "Oct 18, 05:02 - 07:15" });

    await fake.emit(fake.click("deleteSessions", OWNER, ["4821", "4820"]));
    const t = text(fake.lastPayload());
    expect(t).toContain("Delete 2 sessions?");
    expect(t).toContain("`#4821` `2h 13m`");
    expect(t).toContain("-# If these sessions are recent, deleting them may affect their quotas.");
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toEqual([["deleteSessions", [4821, 4820]]]);
});

test("inspect select sits next to delete select", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("tab:sessions", OWNER));
    const keys = flatten(fake.lastPayload()).flatMap((c) => (c.custom_id ? [c.custom_id.split(":").pop()] : []));
    expect(keys.indexOf("inspectSession")).toBe(keys.indexOf("deleteSessions") + 1);
    const select = comp(fake.lastPayload(), "inspectSession");
    expect(select.options).toHaveLength(10);
    expect(select.options?.[0]).toMatchObject({ label: "#4821, 2h 13m", value: "4821" });
});

test("clear all confirms with the total", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("tab:sessions", OWNER));
    await fake.emit(fake.click("clearSessions", OWNER));
    expect(text(fake.lastPayload())).toContain("Delete all 38 sessions?");
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toEqual([["clearSessions"]]);
});

test('empty sessions tab says "No activity recorded yet."', async () => {
    const { fake } = await open(snapshot({ data: profile({ sessions: [] }) }));
    await fake.emit(fake.click("tab:sessions", OWNER));
    expect(text(fake.lastPayload())).toContain("No activity recorded yet.");
    expect(labels(fake.lastPayload())).not.toContain("Clear all");
});

test("danger zone lists the three actions with their short lines", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("danger", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("**Unlink member**\n-# Deletes their macro channel, keeps their data.");
    expect(t).toContain("**Reset member**\n-# Wipes their progress, keeps the channel.");
    expect(t).toContain("**Delete everything**\n-# Removes their whole profile.");
});

test("danger form needs the exact username", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("danger", OWNER));
    await submitForm(fake, "unlink", { confirm: "someone" });
    const spec = fake.modals.at(-1)?.spec;
    expect(spec?.title).toBe("Unlink, delete channel: truebnuy");
    expect(spec?.text).toContain("Deletes their macro channel.");
    expect(spec?.fields[0]?.label).toBe("Type truebnuy to confirm");
    expect(fake.notifies.at(-1)?.content).toContain("Nothing was done");
    expect(calls).toEqual([]);

    await submitForm(fake, "unlink", { confirm: "truebnuy" });
    expect(calls).toEqual([["unlink"]]);
});

test("reset form shows fresh totals", async () => {
    const { fake, calls, world } = await open();
    await fake.emit(fake.click("danger", OWNER));
    await submitForm(fake, "reset", { confirm: "no" });
    expect(fake.modals.at(-1)?.spec.text).toContain("Gone: 38 sessions, 22 biome finds, 3 badges, `1,240 🌱`, `6,340 XP`.");

    world.preview = { sessions: 1, finds: 1, badges: 0, seeds: 5, xp: 0 };
    await submitForm(fake, "reset", { confirm: "truebnuy" });
    expect(fake.modals.at(-1)?.spec.text).toContain("Gone: 1 session, 1 biome find, 0 badges, `5 🌱`, `0 XP`.");
    expect(calls).toEqual([["reset"]]);
});

test("delete everything runs only on the exact name", async () => {
    const { fake, calls } = await open();
    await fake.emit(fake.click("danger", OWNER));
    await submitForm(fake, "deleteAll", { confirm: "truebnuy" });
    expect(fake.modals.at(-1)?.spec.text).toContain("Deletes their whole profile here, macro channel included.");
    expect(calls).toEqual([["deleteEverything"]]);
});

test("Take confirm is sent with no pings", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("tab:badges", OWNER));
    const take = flatten(fake.lastPayload())
        .find((c) => c.label === "Take")
        ?.custom_id?.split(":")
        .slice(-2)
        .join(":") as string;
    await fake.emit(fake.click(take, OWNER));
    expect(text(fake.lastPayload())).toContain("<@u1>");
    expect(fake.lastPayload().allowedMentions).toEqual(NO_PINGS);
});

test("sessions footer uses the fresh total", async () => {
    const { fake } = await open(snapshot({ sessionTotal: 250 }));
    await fake.emit(fake.click("tab:sessions", OWNER));
    expect(text(fake.lastPayload())).toContain("Page 1 of 2, 250 total sessions");
});

test("running session is skipped by the list and the select alike", async () => {
    const data = profile({ user: user({ current_status: "active" }), sessions: sessions(3) });
    const { fake } = await open(snapshot({ data, sessionTotal: 3 }));
    await fake.emit(fake.click("tab:sessions", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("Currently macroing");
    expect(t).not.toContain("`#4821`");
    expect(t).toContain("2 total sessions");
    expect(comp(fake.lastPayload(), "deleteSessions").options?.map((o) => o.value)).toEqual(["4820", "4819"]);
});

/** Counts every component the way Discord does: each nested one, plus the top-level rows and containers. */
const countComponents = (payload: ViewPayload) => flatten(payload).length;

test("the busiest screens stay within 40 components", async () => {
    const full = profile({
        user: user({ current_status: "active" }),
        flowersEnabled: true,
        flower: "PEONY",
        badges: getAwardableBadges().map((badge) => ({ user_id: 1, badge, awarded_at: new Date() })),
        biomes: getAwardableBadges().map((biome) => ({ biome, count: 1 })),
        sessions: sessions(40),
    });
    const { fake } = await open(snapshot({ data: full, sessionTotal: 40 }));
    expect(countComponents(fake.lastPayload())).toBeLessThanOrEqual(40);
    for (const tab of ["biomes", "badges", "sessions", "quality"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        expect(countComponents(fake.lastPayload())).toBeLessThanOrEqual(40);
    }
});

test("a member who left the server gets a notice and nothing is changed", async () => {
    const { fake, calls } = await open(snapshot({ data: null, channel: null }), { present: false });
    await fake.emit(fake.click("setupOnly", OWNER));
    expect(fake.notifies.at(-1)?.content).toBe("That user isn't in this server.");
    expect(calls).toEqual([]);
});

// --- Quality tab ---

const rareFind = (at: string, status: VoteStatus, id: string): RareFind => ({
    eventId: 1,
    biome: "GLITCHED",
    at: new Date(at),
    macroMessageId: "m",
    macroChannelId: "c",
    vote: {
        id,
        status,
        decidedBy: status === VoteStatus.ADMIN_DENIED ? "a1" : null,
        channelId: "fc",
        messageId: "fm",
        jumpLink: "https://j",
        real: 2,
        fake: 9,
    },
});

const logRow = (at: string, entry: Pick<MemberLogRow, "kind" | "detail">): MemberLogRow =>
    ({ id: at, guild_id: "g1", discord_user_id: "u1", by_discord_id: "a1", created_at: new Date(at), ...entry }) as MemberLogRow;

const networkPost = (at: string, origin: string): NetworkPostRow =>
    ({
        id: "p1",
        origin_guild_id: origin,
        origin_name: "Sol Hunters",
        biome: "GLITCHED",
        finder_discord_id: "u1",
        vote_status: "fake",
        vote_decided_by: null,
        published_at: new Date(at),
        created_at: new Date(at),
        simulated: false,
    }) as NetworkPostRow;

function qualitySnapshot() {
    const finds = [
        rareFind("2026-10-21T10:00:00Z", VoteStatus.COMMUNITY_FAKE, "v1"),
        rareFind("2026-10-01T10:00:00Z", VoteStatus.COMMUNITY_REAL, "v2"),
        rareFind("2026-09-20T10:00:00Z", VoteStatus.COMMUNITY_REAL, "v3"),
    ];
    const log = [
        logRow("2026-10-20T10:00:00Z", { kind: "sessions_deleted", detail: { count: 4 } }),
        logRow("2026-10-19T10:00:00Z", { kind: "badge_taken", detail: { badge: "GLITCHED" } }),
        logRow("2026-10-18T10:00:00Z", { kind: "seeds_xp", detail: { seeds: -500, xp: 0 } }),
        logRow("2026-10-12T10:00:00Z", { kind: "finds_changed", detail: { biome: "GLITCHED", from: 5, to: 2 } }),
        logRow("2026-10-10T10:00:00Z", { kind: "auto_delete_paused", detail: {} }),
    ];
    const quality = buildMemberQuality(finds, [networkPost("2026-10-15T10:00:00Z", "other")], log, new Date("2026-10-25T00:00:00Z"));
    return snapshot({ data: profile({ rareFinds: finds }), quality });
}

test("Quality tab: level, rare finds, admin action counts and the newest history first", async () => {
    const { fake } = await open(qualitySnapshot());
    await fake.emit(fake.click("tab:quality", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("## `truebnuy`'s Quality\n🔴 **Not trusted**, 2 fakes in 4 rare finds");
    expect(t).toContain("This server `✅ 2 real` `❌ 1 fake`");
    expect(t).toContain("Network `✅ 0 real` `❌ 1 fake`");
    expect(t).toContain("🗑️ **4** sessions deleted, 🏅 **1** badge taken, ✂️ **3** finds removed");
    expect(t.indexOf("❌ **Glitched** voted fake `✅ 2` `❌ 9`")).toBeLessThan(t.indexOf("🗑️ **4 sessions** deleted by <@a1>"));
    expect(t).toContain("❌ **Glitched** voted fake by the Network\n-# <t:");
    expect(t).toContain(", Network, from Sol Hunters");
    expect(t).toContain("🌱 **-500 Seeds** by <@a1>");
    // 7 rows: 5 on page 1, Review only on the local find (the Network one is another server's).
    expect(labels(fake.lastPayload()).filter((l) => l === "Review")).toHaveLength(1);
    await fake.emit(fake.click("next", OWNER));
    const second = text(fake.lastPayload());
    expect(second).toContain("✂️ **3 Glitched finds** removed by <@a1>");
    expect(second).toContain("⏸️ **Auto-delete** paused by <@a1>");
});

test("History renders the pause and unpause log kinds", () => {
    const render = (entry: Parameters<typeof logRow>[1]) =>
        qualityEventText({ type: "log", at: new Date("2026-10-10T10:00:00Z"), log: logRow("2026-10-10T10:00:00Z", entry) } as never, "g1");
    expect(render({ kind: "paused", detail: { message: "Back soon", count: false } })).toContain("⏸️ **Paused** by <@a1>");
    expect(render({ kind: "unpaused", detail: { reason: "admin" } })).toContain("▶️ **Unpaused** by <@a1>");
});

test("Quality tab: Review opens the find's vote as a child and comes back to the tab", async () => {
    const { fake, calls } = await open(qualitySnapshot());
    await fake.emit(fake.click("tab:quality", OWNER));
    await fake.emit(fake.click("review:0", OWNER));
    expect(calls).toContainEqual(["review", "v1", "g1", OWNER]);
    expect(labels(fake.lastPayload())).toContain("Back from v1");
    await fake.emit(fake.click("back", OWNER));
    expect(text(fake.lastPayload())).toContain("'s Quality");
});

test("opens on the Quality tab when asked", async () => {
    const { deps } = fakeDeps({ snap: qualitySnapshot() });
    const fake = createFakeViewTransport();
    void fake.run(memberAdminView(member, deps, { tab: "quality" }), undefined, OWNER);
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("'s Quality");
});

test("a moderator's panel only looks, reviews and pauses", async () => {
    const { deps, calls } = fakeDeps({ snap: snapshot() });
    const fake = createFakeViewTransport();
    const view = memberAdminView(member, deps, { limited: true });
    void fake.run(view, undefined, OWNER);
    await fake.flush();
    const seen = new Set<string>();
    for (const tab of ["profile", "biomes", "badges", "sessions", "quality"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        for (const label of labels(fake.lastPayload())) seen.add(label);
    }
    for (const label of ["Manage", "Adjust", "Open", "Give", "Take", "Clear all"]) expect([...seen]).not.toContain(label);
    for (const key of ["manage", "adjust", "danger", "reset", "deleteAll", "badge:0", "clearSessions", "deleteSessions", "pickBiome"])
        expect(Object.keys(view.on ?? {})).not.toContain(key);
    await fake.emit(fake.click("tab:profile", OWNER));
    await submitForm(fake, "pause", { message: "Back soon" });
    expect(calls).toEqual([["pause", "Back soon"]]);
});

test("every button a moderator sees works, pages included", async () => {
    const { deps } = fakeDeps({ snap: qualitySnapshot() });
    const fake = createFakeViewTransport();
    const view = memberAdminView(member, deps, { limited: true });
    void fake.run(view, undefined, OWNER);
    await fake.flush();
    const drawn = new Set<string>();
    for (const tab of ["profile", "biomes", "badges", "sessions", "quality"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        for (const c of flatten(fake.lastPayload())) if (c.custom_id) drawn.add(c.custom_id.split(":").slice(2).join(":"));
    }
    expect([...drawn].filter((key) => !(key in (view.on ?? {})))).toEqual([]);
    for (const key of ["pause", "next", "inspectSession", "review:0"]) expect([...drawn]).toContain(key);
    await fake.emit(fake.click("tab:sessions", OWNER));
    const before = JSON.stringify(flatten(fake.lastPayload()));
    await fake.emit(fake.click("next", OWNER));
    expect(JSON.stringify(flatten(fake.lastPayload()))).not.toBe(before);
});

test("every tab and screen fits Discord's 40 components, with its fullest page and the Close button", async () => {
    const pause = {
        id: 1,
        guild_id: "g1",
        discord_user_id: "u1",
        by_discord_id: "a1",
        started_at: new Date("2026-10-20T00:00:00Z"),
        until: null,
    } as unknown as MemberAdminSnapshot["pause"];
    const fakes = Array.from({ length: 12 }, (_, i) => rareFind(`2026-10-${10 + i}T10:00:00Z`, VoteStatus.COMMUNITY_FAKE, `v${i}`));
    const quality = buildMemberQuality(fakes, [], []);
    const { fake } = await open(snapshot({ pause, quality, sessionTotal: 38, data: profile({ sessions: sessions(38) }) }));
    const fits = () => {
        const p = fake.lastPayload();
        expect(flatten(p).filter((c) => "type" in c).length).toBeLessThanOrEqual(40);
        return labels(p);
    };
    expect(fits()).toContain("Close");
    for (const tab of ["biomes", "badges", "sessions", "quality"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        expect(fits()).toContain("Close");
    }
    await fake.emit(fake.click("tab:profile", OWNER));
    await fake.emit(fake.click("manage", OWNER));
    fits();
});
