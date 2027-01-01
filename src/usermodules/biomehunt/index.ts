import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { slashSync } from "@/core/command/slash-sync";
import { defineCog } from "@/define";
import { Logger } from "@/utils/logging";
import _admin from "./commands/admin.command";
import _bh from "./commands/bh.command";
import _checkVote from "./commands/check-vote.command";
import _manageMember from "./commands/manage-member.command";
import _network from "./commands/network.command";
import _networkAdmin from "./commands/network-admin.command";
import _owner from "./commands/owner.command";
import _stats from "./commands/stats.command";
import _vote from "./commands/vote.command";
import _webhook from "./commands/webhook.command";
import { biomeVoteComponent } from "./components/biome-vote.component";
import { casualVoteComponent } from "./components/casual-vote.component";
import { forwardInfoComponent } from "./components/forward-info.component";
import { networkReviewComponent } from "./components/network-review.component";
import { networkVoteComponent } from "./components/network-vote.component";
import { pauseNoticeComponent } from "./components/pause-notice.component";
import { shopManageComponent } from "./components/shop-manage.component";
import { webhookComponent } from "./components/webhook.component";
import { sendWelcome, welcomeComponent } from "./components/welcome.component";
import {
    BIOMEHUNT_SCHEMA,
    HELD_LOGS,
    HERBARIUM_BACKFILL,
    INFINITY_BADGE_BACKFILL,
    LEFT_AT_SCHEMA,
    NETWORK_OWNER_NOTICE,
    PAUSE_BACKFILL,
    ROLE_APPROVALS,
    ROLE_JOBS_OUTLIVE_PROFILE,
} from "./migrations";
import { loadBiomeRegistry, seedDefaultBiomes } from "./repository/biomes.repository";
import { forgetActivityRole, forgetChannel, getGuildsWithoutStaffAccess, getSettingsChannels } from "./repository/guilds.repository";
import { loadMerchantRegistry, seedDefaultMerchants } from "./repository/merchants.repository";
import { loadChannelIndex, markMembersPresent } from "./repository/users.repository";
import { processIncomingMessage } from "./services/activity.service";
import { forgetMacroChannel, isChannelGone } from "./services/macro-channel.service";
import { memberCameBack, memberLeft, reconcileMembers } from "./services/member-left.service";
import { loadNormalBiome } from "./services/normal-biome.service";
import { forgetStaffRoles, getStaffRoles, loadStaffRoles } from "./services/staff.service";
import { syncStaffAccess } from "./services/staff-access.service";
import { channelNameWorker } from "./workers/channel-name.worker";
import { counterWorker } from "./workers/counter.worker";
import { networkDailyWorker } from "./workers/network-daily.worker";
import { networkPublishWorker } from "./workers/network-publish.worker";
import { networkVoteCloseWorker } from "./workers/network-vote-close.worker";
import { roleWorker } from "./workers/role.worker";
import { regrantOnJoin, shopRolesWorker } from "./workers/shop-roles.worker";
import { statusWorker } from "./workers/status.worker";
import { voteCloseWorker } from "./workers/vote-close.worker";
import { weeklyMinimumWorker } from "./workers/weekly-minimum.worker";

const logger = new Logger("biomehunt");

let memberChecks: Promise<void> = Promise.resolve();

/** One server at a time: after an outage many come back together, and Discord limits how often members can be asked for. */
function checkMembers(guild: Guild): Promise<void> {
    memberChecks = memberChecks
        .then(() => reconcileMembers(guild))
        .catch((err) => logger.error(err instanceof Error ? err : new Error(String(err)), { guild: guild.id }));
    return memberChecks;
}

/** What Discord changed, or an older version didn't do, while the bot was off. */
async function catchUp(client: BotClient): Promise<void> {
    for (const guild of client.guilds.cache.values()) {
        if (!guild.available) continue;
        await checkMembers(guild);
    }
    for (const { guild_id, channel_id } of await getSettingsChannels()) {
        const guild = client.guilds.cache.get(guild_id);
        if (!guild?.available) continue;
        if (await isChannelGone(guild, channel_id)) await forgetChannel(guild_id, channel_id);
    }
    for (const guildId of await getGuildsWithoutStaffAccess()) {
        const guild = client.guilds.cache.get(guildId);
        if (!guild?.available) continue;
        await syncStaffAccess(guild)
            .then(({ rest }) => rest)
            .catch((err) => logger.error(err instanceof Error ? err : new Error(String(err)), { guild: guildId }));
    }
}

export default defineCog({
    name: "biomehunt",
    title: "Biome hunting",
    description: "Tracks macro-driven activity, enforces quotas, and automates roles.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    // Ignoring macro messages while the workers run would make everyone inactive and delete their channels.
    toggle: { default: true, keepsRunning: true },

    commands: [_bh, _admin, _owner, _stats, _manageMember, _checkVote, _network, _networkAdmin, _vote, _webhook],

    migrations: [
        BIOMEHUNT_SCHEMA,
        INFINITY_BADGE_BACKFILL,
        HERBARIUM_BACKFILL,
        PAUSE_BACKFILL,
        LEFT_AT_SCHEMA,
        ROLE_JOBS_OUTLIVE_PROFILE,
        NETWORK_OWNER_NOTICE,
        ROLE_APPROVALS,
        HELD_LOGS,
    ],

    workers: [
        statusWorker,
        roleWorker,
        counterWorker,
        channelNameWorker,
        voteCloseWorker,
        networkPublishWorker,
        networkVoteCloseWorker,
        networkDailyWorker,
        shopRolesWorker,
        weeklyMinimumWorker,
    ],

    components: [
        biomeVoteComponent(),
        casualVoteComponent(),
        forwardInfoComponent(),
        networkReviewComponent(),
        networkVoteComponent(),
        pauseNoticeComponent(),
        shopManageComponent(),
        webhookComponent(),
        welcomeComponent(),
    ],

    events: {
        async guildCreate(client, guild) {
            await sendWelcome(client, guild);
            await checkMembers(guild);
        },

        /** It was down, maybe since boot: joins and leaves in that time came without an event. */
        async guildAvailable(client, guild) {
            // While the bot starts, `catchUp` does this.
            if (client.isReady()) await checkMembers(guild);
        },

        async roleDelete(client, role) {
            if (await forgetStaffRoles(role.guild.id, (id) => id === role.id)) slashSync(client).requestSync(role.guild.id);
            await forgetActivityRole(role.guild.id, role.id);
        },

        async channelDelete(_client, channel) {
            if (channel.isDMBased()) return;
            await forgetChannel(channel.guild.id, channel.id);
            await forgetMacroChannel(channel.id);
        },

        async guildMemberAdd(_client, member) {
            memberCameBack(member.guild.id, member.id);
            await markMembersPresent(member.guild.id, [member.id]).catch((err) =>
                logger.error(err instanceof Error ? err : new Error(String(err)), { guild: member.guild.id }),
            );
            await regrantOnJoin(member);
        },

        async guildMemberRemove(client, member) {
            await memberLeft(client, member.guild, member.id);
        },

        async messageCreate(_client, message) {
            if (!message.guild) return;
            if (!message.webhookId) return;
            await processIncomingMessage(message).catch((err) => {
                logger.error(err instanceof Error ? err : new Error(String(err)));
            });
        },
    },

    staffRoles: (guildId) => Object.values(getStaffRoles(guildId)).flat(),

    start: loadStaffRoles,

    async onReady(client) {
        // Staff roles deleted while the bot was off.
        for (const guild of client.guilds.cache.values()) {
            // An outage: its roles aren't loaded, which is not the same as deleted.
            if (!guild.available) continue;
            if (await forgetStaffRoles(guild.id, (id) => !guild.roles.cache.has(id))) slashSync(client).requestSync(guild.id);
        }

        logger.info("Loading biome registry...");
        await seedDefaultBiomes();
        await loadBiomeRegistry();
        await loadNormalBiome();
        await seedDefaultMerchants();
        await loadMerchantRegistry();

        logger.info("Loading channel index...");
        await loadChannelIndex();

        // In the background: neither may delay the workers or stop the module from starting.
        void catchUp(client).catch((err) => logger.error(err instanceof Error ? err : new Error(String(err))));

        logger.info("Biome Hunt ready.");
    },
});
