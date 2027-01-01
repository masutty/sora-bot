import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import type { ViewDefinition } from "@/define";
import { getDelayedForwardConfigs } from "../repository/delayed-forwards.repository";
import { getForwardConfigs } from "../repository/forwards.repository";
import {
    getNetworkExclusions,
    getNetworkGuild,
    getNetworkPings,
    isNetworkBanned,
    setNetworkPing,
    updateNetworkConfig,
} from "../repository/network.repository";
import { evaluateEligibility, loadEligibility } from "../services/network-eligibility.service";
import {
    defaultMembershipDeps,
    ensureNetworkRow,
    excludeMember,
    includeMember,
    leaveNetwork,
    submitJoinRequest,
} from "../services/network-membership.service";
import { makeNetworkItem, missingPostPermissions } from "../services/network-setup.service";
import { pingProblem, postProblem } from "../services/pick-check.service";
import { forStaff } from "../services/staff.service";
import { dropAlertsRole, letSeeAlerts } from "../services/staff-access.service";
import { NetworkStatus } from "../types";
import { defaultForwardsDeps, forwardsView } from "./forwards.view";
import { closeAs } from "./guide.view";
import { type NetworkMenuDeps, type NetworkMenuState, type NetworkSnapshot, networkMenuView } from "./network-menu.view";

/** What is stored, minus channels and roles deleted in Discord: those count as not set. */
async function loadNetworkSnapshot(guild: Guild): Promise<NetworkSnapshot> {
    const [row, pings, report, banned, exclusions] = await Promise.all([
        getNetworkGuild(guild.id),
        getNetworkPings(guild.id),
        loadEligibility(guild.id),
        isNetworkBanned("guild", guild.id),
        getNetworkExclusions(guild.id),
    ]);
    const channel = (id: string | null | undefined) => (id && guild.channels.cache.has(id) ? id : null);
    const role = (id: string | null | undefined) => (id && guild.roles.cache.has(id) ? id : null);
    const settings = {
        networkChannelId: channel(row?.network_channel_id),
        staffChannelId: channel(row?.staff_channel_id),
        staffRoleId: role(row?.staff_role_id),
    };
    return {
        ...settings,
        status: row?.status ?? NetworkStatus.NONE,
        forced: row?.forced ?? false,
        // As `publishBlocker` decides it, on what is stored.
        held: row?.status === NetworkStatus.MEMBER && row.forced && report.gaps.length > 0,
        banned,
        missing: {
            networkChannel: missingPostPermissions(guild, settings.networkChannelId),
            staffChannel: missingPostPermissions(guild, settings.staffChannelId),
        },
        announceRoleId: role(row?.announce_role_id),
        inviteUrl: row?.invite_url ?? null,
        pings: Object.fromEntries(pings.filter((p) => role(p.role_id)).map((p) => [p.biome, p.role_id])),
        gaps: evaluateEligibility({ ...report.facts, ...settings }),
        card: report.card,
        exclusions,
    };
}

function defaultNetworkMenuDeps(client: BotClient, guild: Guild): NetworkMenuDeps {
    const membership = defaultMembershipDeps(client);
    return {
        guildId: guild.id,
        load: () => loadNetworkSnapshot(guild),
        pingProblem: (userId, roleId) => pingProblem(guild, userId, roleId),
        postProblem: (userId, channelId) => postProblem(guild, userId, channelId),
        ensureRow: async () => {
            await ensureNetworkRow(guild.id, membership);
        },
        updateConfig: (patch) => updateNetworkConfig(guild.id, patch),
        setPing: (biome, roleId) => setNetworkPing(guild.id, biome, roleId),
        localForwardChannelIds: async () => {
            const [live, delayed] = await Promise.all([getForwardConfigs(guild.id), getDelayedForwardConfigs(guild.id)]);
            return new Set([...live, ...delayed].map((f) => f.channel_id));
        },
        make: (item) => makeNetworkItem(guild, item),
        letSeeAlerts: (channelId, roleId) => letSeeAlerts(guild, channelId, roleId),
        dropAlertsRole: (channelId, roleId) => dropAlertsRole(guild, channelId, roleId),
        submitJoin: () => submitJoinRequest(guild.id, membership),
        leave: (from) => leaveNetwork(guild.id, membership, [from]),
        exclude: async (userId, adminId) => {
            await excludeMember(guild.id, userId, adminId, membership);
        },
        include: async (userId) => {
            await includeMember(guild.id, userId, membership);
        },
        openForwarding: async (c) => {
            await c.open(closeAs(forwardsView(defaultForwardsDeps(client, guild)), "Back to Network"), {});
        },
    };
}

export function networkMenuFor(client: BotClient, guild: Guild): ViewDefinition<NetworkMenuState, void, undefined> {
    return forStaff(guild, "admin", networkMenuView(defaultNetworkMenuDeps(client, guild)));
}
