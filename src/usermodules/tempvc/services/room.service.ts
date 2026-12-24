import { unix } from "@/utils/format";
import { Logger } from "@/utils/logging";
import type * as blocksRepo from "../repository/blocks.repository";
import type * as channelsRepo from "../repository/channels.repository";
import type * as generatorsRepo from "../repository/generators.repository";
import type * as guildsRepo from "../repository/guilds.repository";
import type * as namesRepo from "../repository/names.repository";
import { flagOn, ownerPerms, settings } from "../settings";
import { type ChannelRow, type GuildConfig, TempVcError } from "../types";
import type { ShortLivedTracker } from "./antispam";
import { decide } from "./decide";
import type { Gateway, MemberInfo } from "./gateway";
import { checkName, fillTemplate, hasLink, lowestFree } from "./naming";
import type { Notifier } from "./notifier";
import { state } from "./state";

const logger = new Logger("tempvc");
const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

export type Repo = Pick<typeof guildsRepo, "getConfig"> &
    Pick<typeof generatorsRepo, "removeGenerator"> &
    Pick<typeof channelsRepo, "insertChannel" | "setOwner" | "deleteChannel"> &
    Pick<typeof namesRepo, "getName" | "setName"> &
    Pick<typeof blocksRepo, "getBlock" | "saveBlock" | "markNotified" | "removeBlock">;

export interface RoomDeps {
    repo: Repo;
    gateway: Gateway;
    notifier: Notifier;
    tracker: ShortLivedTracker;
    /** Whether the server has this module on. Off stops new channels only; open ones still close. */
    enabled(guildId: string): boolean;
    now(): number;
    /** Runs `fn` after `ms`; the returned function cancels it. */
    after(ms: number, fn: () => void): () => void;
}

export interface BlockInput {
    guildId: string;
    userId: string;
    by: string;
    /** Null = permanent. */
    seconds: number | null;
    reason: string | null;
}

export interface RenameInput {
    guildId: string;
    targetId: string;
    name: string;
}

export interface RoomService {
    joined(member: MemberInfo, channelId: string): Promise<void>;
    left(member: MemberInfo, channelId: string): Promise<void>;
    /** Someone left the server: checks its open channels, since no voice event may tell which one they were in. */
    memberGone(guildId: string): Promise<void>;
    /** A channel was deleted in Discord, by anyone. */
    channelDeleted(channelId: string): Promise<void>;
    /** Sets the name of the member's next channels and returns it. Open channels keep theirs. */
    rename(input: RenameInput): Promise<string>;
    block(input: BlockInput): Promise<void>;
    /** False when they weren't blocked. */
    unblock(input: { guildId: string; userId: string; by: string }): Promise<boolean>;
    /** Brings the tables in line with Discord after downtime, for one server or all of them. */
    reconcile(guildId?: string): Promise<void>;
}

export function createRoomService({ repo, gateway, notifier, tracker, enabled, now, after }: RoomDeps): RoomService {
    /** Generator joins run one at a time per server, so two of them can't pass a limit or share a number. */
    const queues = new Map<string, Promise<void>>();
    /** Members of each open channel, in the order they joined. */
    const joinOrder = new Map<string, string[]>();
    const pendingDeletes = new Map<string, () => void>();
    /** Being deleted in Discord right now, so nobody can be sent there. */
    const closing = new Set<string>();
    /**
     * Just created, with the owner still on the way in. Discord can confirm a move before its voice event comes,
     * and until then the channel looks empty. The value cancels the wait.
     */
    const arriving = new Map<string, () => void>();
    /** Open channels whose creator is staff, which Antispam may have to spare. */
    const staffRooms = new Set<string>();

    const people = (guildId: string, channelId: string) => gateway.members(guildId, channelId)?.filter((m) => !m.isBot) ?? null;

    /** For loops over channels or members: one failure must not stop the rest. */
    const attempt = (work: Promise<void>) => work.catch((err) => logger.error(asError(err)));

    function inQueue(guildId: string, job: () => Promise<void>): Promise<void> {
        const run = (queues.get(guildId) ?? Promise.resolve()).then(job);
        const settled = run
            .catch(() => {})
            .finally(() => {
                if (queues.get(guildId) === settled) queues.delete(guildId);
            });
        queues.set(guildId, settled);
        return run;
    }

    function cancelDelete(channelId: string): void {
        pendingDeletes.get(channelId)?.();
        pendingDeletes.delete(channelId);
    }

    function arrived(channelId: string): void {
        arriving.get(channelId)?.();
        arriving.delete(channelId);
    }

    async function forget(channelId: string): Promise<void> {
        arrived(channelId);
        cancelDelete(channelId);
        joinOrder.delete(channelId);
        staffRooms.delete(channelId);
        state.removeChannel(channelId);
        await repo.deleteChannel(channelId);
    }

    /** Deletes the channel in Discord first: if that fails the row stays, and the next boot tries again. */
    async function remove(row: ChannelRow): Promise<void> {
        closing.add(row.channel_id);
        try {
            await gateway.deleteChannel(row.guild_id, row.channel_id);
            await forget(row.channel_id);
        } finally {
            closing.delete(row.channel_id);
        }
    }

    async function nameFor(config: GuildConfig, member: MemberInfo, number: number): Promise<string> {
        const saved = config.name_mode === "members" ? await repo.getName(member.guildId, member.id) : null;
        const blockLinks = flagOn(config, "BLOCK_LINKS_IN_NAMES");
        // It may have been saved while links were allowed.
        if (saved && !(blockLinks && hasLink(saved))) return saved;
        const vars = { userName: member.userName, userDisplay: member.displayName, userId: member.id, number };
        return fillTemplate(config.name_template, vars, blockLinks);
    }

    async function countShortLived(config: GuildConfig, row: ChannelRow, spared: boolean, emptiedAt: number): Promise<void> {
        if (!flagOn(config, "ANTISPAM") || spared) return;
        if (!tracker.record(row.guild_id, row.creator_id, row.created_at.getTime(), emptiedAt)) return;
        if (await repo.getBlock(row.guild_id, row.creator_id)) return;
        const until = new Date(now() + settings.antispam.blockMs);
        await repo.saveBlock({
            guild_id: row.guild_id,
            user_id: row.creator_id,
            reason: settings.antispam.reason,
            blocked_by: null,
            expires_at: until,
        });
        await notifier.antispamBlock(config, row.creator_id, until);
    }

    async function closeEmpty(channelId: string, emptiedAt: number, config: GuildConfig): Promise<void> {
        const row = state.channel(channelId);
        if (!row || closing.has(channelId) || people(row.guild_id, channelId)?.length) return;
        const spared = staffRooms.has(channelId) && flagOn(config, "STAFF_BYPASS");
        await remove(row);
        await notifier.log(config, `Deleted the channel of <@${row.owner_id}>.`);
        await countShortLived(config, row, spared, emptiedAt);
    }

    async function closeWhenEmpty(row: ChannelRow): Promise<void> {
        const { channel_id: channelId, guild_id: guildId } = row;
        if (pendingDeletes.has(channelId)) return;
        const emptiedAt = now();
        const config = await repo.getConfig(guildId);
        const close = () => closeEmpty(channelId, emptiedAt, config);
        if (config.empty_delay_s === 0) return close();
        // Someone may have come back, or another check set the timer, while the settings loaded.
        if (people(guildId, channelId)?.length || pendingDeletes.has(channelId)) return;
        pendingDeletes.set(
            channelId,
            after(config.empty_delay_s * 1000, () => {
                pendingDeletes.delete(channelId);
                void close().catch((err) => logger.error(asError(err)));
            }),
        );
    }

    /** Applies the rules to an open channel after someone came or went: empty ones close, ownerless ones get an owner. */
    async function check(channelId: string): Promise<void> {
        const row = state.channel(channelId);
        if (!row || arriving.has(channelId) || closing.has(channelId)) return;
        const inside = people(row.guild_id, channelId);
        if (inside === null) return forget(channelId);
        if (inside.length === 0) return closeWhenEmpty(row);
        if (inside.some((m) => m.id === row.owner_id)) return;
        const config = await repo.getConfig(row.guild_id);
        if (!flagOn(config, "PASS_OWNERSHIP")) return;
        // Read again: people may have moved, or the channel closed, while the settings loaded.
        const current = state.channel(channelId);
        const present = new Set(people(row.guild_id, channelId)?.map((m) => m.id));
        if (!current || present.has(current.owner_id)) return;
        const next = (joinOrder.get(channelId) ?? []).find((id) => present.has(id)) ?? [...present][0];
        if (!next) return;
        state.setChannel({ ...current, owner_id: next });
        await repo.setOwner(channelId, next);
        await gateway.setOwnerPerms(row.guild_id, channelId, { from: current.owner_id, to: next, perms: ownerPerms(config) });
        await notifier.log(config, `<#${channelId}> now belongs to <@${next}>, after <@${current.owner_id}> left.`);
    }

    /** The bot couldn't move them out of the generator: they shouldn't be left waiting there. */
    async function giveUp(config: GuildConfig, member: MemberInfo, generatorId: string): Promise<void> {
        await gateway.disconnect(member, generatorId);
        await notifier.refused(member, generatorId, "failed");
        await notifier.failure(config, member.id, generatorId);
    }

    const waitingIn = (member: MemberInfo, generatorId: string) =>
        people(member.guildId, generatorId)?.some((m) => m.id === member.id) ?? false;

    async function create(config: GuildConfig, member: MemberInfo, generatorId: string): Promise<void> {
        const { guildId } = member;
        const number = lowestFree(state.channelsOf(guildId).map((c) => c.number));
        const name = await nameFor(config, member, number);
        let channelId: string;
        try {
            channelId = await gateway.createChannel({ guildId, generatorId, name, copyGenerator: flagOn(config, "COPY_GENERATOR") });
        } catch (err) {
            logger.error(asError(err));
            return giveUp(config, member, generatorId);
        }

        let row: ChannelRow;
        try {
            row = await repo.insertChannel({
                channel_id: channelId,
                guild_id: guildId,
                owner_id: member.id,
                creator_id: member.id,
                number,
            });
        } catch (err) {
            await gateway.deleteChannel(guildId, channelId);
            throw err;
        }
        arriving.set(channelId, () => {});
        state.setChannel(row);
        if (member.isStaff) staffRooms.add(channelId);
        if (await gateway.move(member, generatorId, channelId)) {
            // Unless the event already came, give it a moment, then apply the rules as usual.
            if (arriving.has(channelId)) {
                const cancel = after(settings.arrivalMs, () => {
                    arrived(channelId);
                    void check(channelId).catch((err) => logger.error(asError(err)));
                });
                arriving.set(channelId, cancel);
            }
            const perms = ownerPerms(config);
            // They may have left already, and the channel closed or passed on.
            if (perms.length && state.channel(channelId)?.owner_id === member.id)
                await gateway.setOwnerPerms(guildId, channelId, { from: null, to: member.id, perms });
            return notifier.log(config, `Created <#${channelId}> for <@${member.id}>.`);
        }
        arrived(channelId);
        // Still waiting there means the bot may not move them, which is not their doing.
        if (waitingIn(member, generatorId)) {
            await remove(row).catch((err) => logger.error(asError(err)));
            return giveUp(config, member, generatorId);
        }
        await closeEmpty(channelId, now(), config);
        // Still open when someone else got in first.
        await check(channelId);
    }

    async function useGenerator(member: MemberInfo, generatorId: string): Promise<void> {
        const { guildId } = member;
        // They may have left, or been moved by an earlier job, while this one waited.
        if (!enabled(guildId) || !waitingIn(member, generatorId)) return;
        const [config, block] = await Promise.all([repo.getConfig(guildId), repo.getBlock(guildId, member.id)]);
        const rooms = state
            .channelsOf(guildId)
            .filter((c) => !closing.has(c.channel_id) && gateway.members(guildId, c.channel_id) !== null);
        const decision = decide({
            config,
            block,
            owned: rooms.filter((c) => c.owner_id === member.id),
            guildCount: rooms.length,
            isStaff: member.isStaff,
        });
        switch (decision.kind) {
            case "blocked":
                await gateway.disconnect(member, generatorId);
                if (decision.block.notified) return;
                await repo.markNotified(guildId, member.id);
                return notifier.blocked(member, generatorId, decision.block);
            case "existing":
                if (await gateway.move(member, generatorId, decision.channelId)) return;
                return waitingIn(member, generatorId) ? giveUp(config, member, generatorId) : undefined;
            case "server_full":
                await gateway.disconnect(member, generatorId);
                return notifier.refused(member, generatorId, "server_full");
            case "create":
                return create(config, member, generatorId);
        }
    }

    async function reconcileGuild(guildId: string): Promise<void> {
        // In an outage every channel looks gone. The server's return runs this again.
        if (!gateway.guildReady(guildId)) return;
        for (const row of state.channelsOf(guildId)) {
            const inside = people(guildId, row.channel_id);
            if (inside?.length === 0) {
                const busy = [pendingDeletes, closing, arriving].some((set) => set.has(row.channel_id));
                if (!busy) await attempt(remove(row));
                continue;
            }
            if (inside && !joinOrder.has(row.channel_id))
                joinOrder.set(
                    row.channel_id,
                    inside.map((m) => m.id),
                );
            await attempt(check(row.channel_id));
        }
        for (const generatorId of state.generatorsOf(guildId)) {
            const waiting = people(guildId, generatorId);
            if (waiting === null) await attempt(service.channelDeleted(generatorId));
            for (const member of waiting ?? []) await attempt(useGenerator(member, generatorId));
        }
    }

    const service: RoomService = {
        async joined(member, channelId) {
            if (member.isBot) return;
            if (state.isGenerator(channelId)) return inQueue(member.guildId, () => useGenerator(member, channelId));
            const row = state.channel(channelId);
            if (!row) return;
            if (row.owner_id === member.id) arrived(channelId);
            cancelDelete(channelId);
            joinOrder.set(channelId, [...(joinOrder.get(channelId) ?? []).filter((id) => id !== member.id), member.id]);
            await check(channelId);
        },

        async left(member, channelId) {
            if (!state.channel(channelId)) return;
            joinOrder.set(
                channelId,
                (joinOrder.get(channelId) ?? []).filter((id) => id !== member.id),
            );
            await check(channelId);
        },

        async memberGone(guildId) {
            for (const row of state.channelsOf(guildId)) await attempt(check(row.channel_id));
        },

        async channelDeleted(channelId) {
            if (state.channel(channelId)) return forget(channelId);
            if (!state.isGenerator(channelId)) return;
            state.removeGenerator(channelId);
            await repo.removeGenerator(channelId);
        },

        async rename({ guildId, targetId, name: raw }) {
            const config = await repo.getConfig(guildId);
            if (config.name_mode === "server") throw new TempVcError("This server sets the channel names.");
            const name = checkName(raw, flagOn(config, "BLOCK_LINKS_IN_NAMES"));
            await repo.setName(guildId, targetId, name);
            return name;
        },

        async block({ guildId, userId, by, seconds, reason }) {
            const expires = seconds === null ? null : new Date(now() + seconds * 1000);
            await repo.saveBlock({ guild_id: guildId, user_id: userId, reason, blocked_by: by, expires_at: expires });
            tracker.reset(guildId, userId);
            const config = await repo.getConfig(guildId);
            const until = expires ? ` until <t:${unix(expires)}:f>` : "";
            await notifier.alert(config, `<@${by}> blocked <@${userId}>${until}.${reason ? `\n**Reason:** ${reason}` : ""}`);
            if (!flagOn(config, "CLOSE_ON_BLOCK")) return;
            for (const row of state.channelsOf(guildId).filter((c) => c.owner_id === userId)) {
                await remove(row).catch((err) => logger.error(asError(err)));
            }
        },

        async unblock({ guildId, userId, by }) {
            if (!(await repo.removeBlock(guildId, userId))) return false;
            await notifier.alert(await repo.getConfig(guildId), `<@${by}> unblocked <@${userId}>.`);
            return true;
        },

        async reconcile(only) {
            // In the queue, so it never mistakes a channel whose member is still on the way in for an empty one.
            for (const guildId of only ? [only] : state.guildIds()) await inQueue(guildId, () => reconcileGuild(guildId));
        },
    };
    return service;
}
