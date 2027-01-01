import { ButtonStyle, SlashCommandBuilder } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { transaction } from "@/database/connection";
import { type CommandContext, confirm, defineCommand, ownerGuard, UserFacingError } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, type FormattedReply, NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { newTraceRef } from "@/utils/trace";
import {
    ALL_BIOME_CATEGORIES,
    BIOME_CATEGORY_LABELS,
    biomeAutocompleteChoices,
    formatBiomeName,
    getBiomesByCategory,
    isKnownBiome,
    rewardsOnDetection,
} from "../constants/biomes.constants";
import { FLOWER_META } from "../constants/flowers.constants";
import { merchantTarget } from "../constants/merchants.constants";
import { inspectMessage } from "../macro-parsers";
import { getEventByMessageId, insertEventIfNew } from "../repository/activity.repository";
import { getDelayedForwardConfig } from "../repository/delayed-forwards.repository";
import { isFlagEnabled } from "../repository/flags.repository";
import { getForwardConfig } from "../repository/forwards.repository";
import { deleteGuildData, getAllGuildIds, getGuildDataSummary, type StaleGuildSummary } from "../repository/guilds.repository";
import { getMerchantEventByMessageId, insertMerchantEventIfNew } from "../repository/merchant-events.repository";
import { getActivePause } from "../repository/pauses.repository";
import { getUserByDiscordId, getUserById, getUsersByDiscordId, lookupChannel } from "../repository/users.repository";
import { applyUserRewardBackfill, grantBiomeReward, planUserRewardBackfill } from "../services/biome-reward.service";
import { setVoteWindow, VOTE_WINDOW_MAX_S, VOTE_WINDOW_MIN_S, type VoteKind } from "../services/biome-vote.service";
import { loadFindRecord } from "../services/find-record.service";
import { rerollFlower } from "../services/flower.service";
import { forwardBiome } from "../services/forward.service";
import { requireMerchant } from "../services/merchant-admin.service";
import { fetchReferencedMessage } from "../services/message-reference.service";
import { parseRelayGuildIds } from "../services/network-publish.service";
import { loadStaffRoles } from "../services/staff.service";
import { type BiomeCategory, BiomeHuntError, type ParsedEvent } from "../types";
import { parseReportView } from "../views/parse-report.view";
import { biomeAdminSubcommandGroup, respondBiomeAdminAutocomplete, runBiomeAdminSubcommand } from "./biome-admin";
import { merchantAdminSubcommandGroup, respondMerchantAutocomplete, runMerchantAdminSubcommand } from "./merchant-admin";
import { relaySimulationToNetwork, runSimulateNetworkMirror } from "./network-admin";

const logger = new Logger("biomehunt.commands.owner");

const BIOME_CATEGORY_CHOICES = ALL_BIOME_CATEGORIES.map((c) => ({ name: BIOME_CATEGORY_LABELS[c], value: c }));

/** Guilds with hunting data (bh_guilds) the bot is no longer a member of. */
async function findStaleGuilds(client: BotClient): Promise<StaleGuildSummary[]> {
    const allGuildIds = await getAllGuildIds();
    const staleIds = allGuildIds.filter((id) => !client.guilds.cache.has(id));
    return getGuildDataSummary(staleIds);
}

function formatGuildList(guilds: StaleGuildSummary[]): string {
    return guilds.map((g) => `- \`${g.guild_id}\` - ${g.user_count} user(s), ${g.macro_channel_count} macro channel(s)`).join("\n");
}

export default defineCommand({
    name: "owner",
    description: "Bot-owner housekeeping for hunting data across all servers.",
    category: CommandCategory.ADMIN,
    botOwnerOnly: true,
    showOnHelp: false,
    // Import reads a Discord attachment, which prefix commands have no option for.
    subcommandModes: { "biome:import": "slash" },

    options: new SlashCommandBuilder()
        .addSubcommand((s) => s.setName("stale").setDescription("Lists servers with hunting data the bot is no longer a member of."))
        .addSubcommand((s) =>
            s
                .setName("stale-cleanup")
                .setDescription("Deletes a server's hunting data - all stale servers if none is given.")
                .addStringOption((o) =>
                    o.setName("guild_id").setDescription("Specific server ID to clean up (omit for all stale servers)").setRequired(false),
                ),
        )
        .addSubcommand((s) =>
            s
                .setName("recalculate-user")
                .setDescription("Backfills Seeds/XP for a user's confirmed biome finds that don't have a reward yet.")
                .addStringOption((o) => o.setName("guild_id").setDescription("Server ID the user's profile is in").setRequired(true))
                .addStringOption((o) => o.setName("discord_user_id").setDescription("Target user's Discord ID").setRequired(true))
                .addStringOption((o) => o.setName("after_date").setDescription("Only events on/after this date (YYYY-MM-DD)"))
                .addStringOption((o) => o.setName("biome").setDescription("Only this specific biome").setAutocomplete(true))
                .addStringOption((o) =>
                    o
                        .setName("category")
                        .setDescription("Only this biome category (ignored if biome is given)")
                        .addChoices(...BIOME_CATEGORY_CHOICES),
                ),
        )
        .addSubcommand((s) =>
            s
                .setName("reroll-flower")
                .setDescription("Rerolls a user's Flower - the only admin-side way to change one once set.")
                .addStringOption((o) => o.setName("discord_user_id").setDescription("Target user's Discord ID").setRequired(true))
                .addStringOption((o) =>
                    o
                        .setName("guild_id")
                        .setDescription("Server ID - only needed if the user has a profile in more than one server")
                        .setRequired(false),
                ),
        )
        // See `runSimulateBiome`'s TSDoc: a dry run (the default) pings nobody, opens no vote and never
        // touches the user's stats; `dry:false` inserts a REAL event that counts and can grant real rewards.
        .addSubcommand((s) =>
            s
                .setName("simulate-biome")
                .setDescription("TESTING: fakes a biome find to test the forward (and, for rare biomes, the community vote).")
                .addStringOption((o) => o.setName("biome").setDescription("Biome to simulate (default Glitched)").setAutocomplete(true))
                .addUserOption((o) => o.setName("user").setDescription("Target user (default: you)"))
                .addBooleanOption((o) =>
                    o.setName("dry").setDescription("No pings, no vote, no event/seeds/XP/badges - nothing changes (default true)"),
                )
                .addBooleanOption((o) =>
                    o
                        .setName("network")
                        .setDescription("Only send a simulated Network Mirror to this server's Network channel (no ping, no vote)"),
                )
                // See `scheduleSimulatedNetworkPost`: rare biome + this server in the Network → a real fan-out to ONLY these servers, as a test.
                .addStringOption((o) =>
                    o
                        .setName("network_relays")
                        .setDescription(
                            "Network server ids (comma-separated) that get this rare find - only those. dry decides test or real",
                        ),
                ),
        )
        .addSubcommand((s) =>
            s
                .setName("parse")
                .setDescription("Shows how a macro message is parsed - nothing is recorded.")
                .addStringOption((o) =>
                    o.setName("message").setDescription("Message link, or its ID if it's in this channel (prefix: or reply to it)"),
                ),
        )
        .addSubcommand((s) =>
            s
                .setName("vote-duration")
                .setDescription("Shows or sets how long new votes stay open - for every server.")
                .addStringOption((o) =>
                    o
                        .setName("type")
                        .setDescription("Which vote")
                        .setRequired(true)
                        .addChoices({ name: "Local (forward post)", value: "local" }, { name: "Network (Mirrors)", value: "network" }),
                )
                .addIntegerOption((o) =>
                    o
                        .setName("seconds")
                        .setDescription("New duration (omit to see the current one)")
                        .setMinValue(VOTE_WINDOW_MIN_S)
                        .setMaxValue(VOTE_WINDOW_MAX_S),
                ),
        )
        .addSubcommand((s) =>
            s
                .setName("simulate-merchant")
                .setDescription("TESTING: fakes a merchant arrival to test its forward.")
                .addStringOption((o) => o.setName("merchant").setDescription("Merchant").setRequired(true).setAutocomplete(true))
                .addUserOption((o) => o.setName("user").setDescription("Target user (default: you)"))
                .addBooleanOption((o) => o.setName("dry").setDescription("No pings, no vote, nothing recorded (default true)")),
        )
        .addSubcommandGroup(biomeAdminSubcommandGroup)
        .addSubcommandGroup(merchantAdminSubcommandGroup),

    async executeAutocomplete(interaction) {
        const focused = interaction.options.getFocused(true);
        if (focused.name === "merchant") return respondMerchantAutocomplete(interaction, focused.value);
        if (focused.name !== "biome") return interaction.respond([]);
        if (interaction.options.getSubcommandGroup(false) === "biome") return respondBiomeAdminAutocomplete(interaction, focused.value);
        await interaction.respond(biomeAutocompleteChoices(focused.value));
    },

    async run(ctx) {
        const sub = ctx.args.getSubcommand();
        await ctx.defer({ ephemeral: true });
        const reply = (payload: FormattedReply) => ctx.reply(payload);

        if (ctx.args.getSubcommandGroup() === "biome") {
            await runBiomeAdminSubcommand(ctx);
            return;
        }

        if (ctx.args.getSubcommandGroup() === "merchant") {
            await runMerchantAdminSubcommand(ctx);
            return;
        }

        if (sub === "stale") {
            await ctx.reply(await renderStaleList(ctx.client));
            return;
        }

        if (sub === "recalculate-user") {
            await runRecalculateUser(ctx, {
                guildId: ctx.args.getString("guild_id", true),
                discordUserId: ctx.args.getString("discord_user_id", true),
                afterDateStr: ctx.args.getString("after_date"),
                biome: ctx.args.getString("biome"),
                category: ctx.args.getString("category") as BiomeCategory | null,
            });
            return;
        }

        if (sub === "reroll-flower") {
            await runOwnerRerollFlower(
                {
                    discordUserId: ctx.args.getString("discord_user_id", true),
                    guildId: ctx.args.getString("guild_id"),
                },
                ctx.client,
                reply,
            );
            return;
        }

        if (sub === "simulate-biome") {
            await runSimulateBiome(ctx);
            return;
        }

        if (sub === "simulate-merchant") {
            await runSimulateMerchant(ctx);
            return;
        }

        if (sub === "parse") {
            await runParseMessage(ctx);
            return;
        }

        if (sub === "vote-duration") {
            const type = ctx.args.getString("type", true);
            // Prefix invocations don't enforce the slash option's choices.
            if (type !== "local" && type !== "network") throw new BiomeHuntError("`type` must be local or network.");
            await reply(EmbedFormatter.success(await setVoteWindow(type satisfies VoteKind, ctx.args.getInteger("seconds"))));
            return;
        }

        await runStaleCleanup(ctx, ctx.client, ctx.args.getString("guild_id"));
    },
});

/** TESTING ONLY - sends a merchant through the real forward pipeline. A dry run records nothing and pings nobody. */
async function runSimulateMerchant(ctx: CommandContext): Promise<void> {
    if (!ctx.guild) throw new UserFacingError("Run this in a server.");
    const merchant = requireMerchant(ctx.args.getString("merchant", true));
    const targetUser = (await ctx.args.getUser("user")) ?? ctx.user;
    const dryRun = ctx.args.getBoolean("dry") ?? true;
    const user = await getUserByDiscordId(ctx.guild.id, targetUser.id);
    if (!user) throw new BiomeHuntError(`<@${targetUser.id}> has no profile in this server.`);

    const target = merchantTarget(merchant.key);
    const [forward, delayed] = await Promise.all([getForwardConfig(ctx.guild.id, target), getDelayedForwardConfig(ctx.guild.id, target)]);
    if (!forward && !delayed)
        throw new BiomeHuntError(`No forward is configured for ${merchant.label} - set one with \`/admin forwarding\`.`);

    const eventId = dryRun
        ? null
        : await insertMerchantEventIfNew(
              {
                  userId: user.id,
                  discordMessageId: `sim-${newTraceRef()}`,
                  merchant: merchant.key,
                  macroType: "simulated",
                  serverLink: null,
              },
              0,
          );
    if (!dryRun && eventId === null) throw new BiomeHuntError("Failed to create the simulated merchant - try again.");

    const channelId = ctx.raw.kind === "prefix" ? ctx.raw.message.channelId : ctx.raw.interaction.channelId;
    const parsed: ParsedEvent = {
        biome: target,
        macroType: "simulated",
        eventType: "started",
        eventTimestamp: new Date(),
        serverLink: null,
    };
    await forwardBiome(ctx.client, ctx.guild.id, user.id, parsed, eventId, `https://discord.com/channels/${ctx.guild.id}/${channelId}`);

    logger.info(
        `Simulated merchant ${merchant.key} for user ${user.id} (guild ${ctx.guild.id}), ${dryRun ? "dry run" : `event ${eventId}`}`,
    );
    await ctx.reply({
        ...EmbedFormatter.success(
            `Simulated ${merchant.label} for <@${targetUser.id}>.\n${dryRun ? "Dry run, nothing was recorded" : `Event ID: \`#${eventId}\`.`}`,
        ),
        allowedMentions: NO_PINGS,
    });
}

async function runParseMessage(ctx: CommandContext): Promise<void> {
    const channelId = ctx.raw.kind === "prefix" ? ctx.raw.message.channelId : ctx.raw.interaction.channelId;
    const reply = ctx.raw.kind === "prefix" ? ctx.raw.message.reference : null;
    const replied = reply?.messageId ? { channelId: reply.channelId, messageId: reply.messageId } : null;
    const message = await fetchReferencedMessage(ctx.client, ctx.args.getString("message"), channelId, replied);
    const raw = { embeds: message.embeds.map((e) => e.toJSON()), components: message.components.map((c) => c.toJSON()) };
    const tracked = lookupChannel(message.channelId);
    const recorded = await getEventByMessageId(message.id);
    const merchantEvent = await getMerchantEventByMessageId(message.id);
    await ctx.open(
        { ...parseReportView(), allowed: ownerGuard },
        {
            inspection: inspectMessage(message),
            webhookId: message.webhookId,
            tracked,
            memberId: tracked ? ((await getUserById(tracked.userId))?.discord_user_id ?? null) : null,
            url: message.url,
            messageId: message.id,
            recorded,
            record: await loadFindRecord(message.url, recorded, tracked?.userId ?? null, message.createdAt),
            merchantEvent,
            pause: tracked ? await getActivePause(tracked.userId) : null,
            raw: JSON.stringify(raw, null, 2),
        },
    );
}

interface RecalculateUserArgs {
    guildId: string;
    discordUserId: string;
    afterDateStr: string | null;
    biome: string | null;
    category: BiomeCategory | null;
}

/**
 * Additive-only backfill: grants Seeds/XP for a user's confirmed biome finds that don't already
 * have a `bh_biome_rewards` row (e.g. finds from before EXPERIMENT_BIOME_ECONOMY was turned on),
 * optionally narrowed by date and/or biome/category. Deliberately ignores that flag entirely - see
 * `planUserRewardBackfill`'s doc comment. Badges are out of scope; never touched here.
 */
async function runRecalculateUser(ctx: CommandContext, args: RecalculateUserArgs): Promise<void> {
    let afterDate: Date | null = null;
    if (args.afterDateStr) {
        afterDate = new Date(args.afterDateStr);
        if (Number.isNaN(afterDate.getTime())) {
            await ctx.reply(EmbedFormatter.error("Invalid after_date - use YYYY-MM-DD."));
            return;
        }
    }

    const user = await getUserByDiscordId(args.guildId, args.discordUserId);
    if (!user) {
        await ctx.reply(EmbedFormatter.info(`<@${args.discordUserId}> has no profile in server \`${args.guildId}\`.`));
        return;
    }

    const biomes = args.biome ? [args.biome] : args.category ? getBiomesByCategory(args.category) : null;

    const plan = await planUserRewardBackfill(user.id, { afterDate, biomes });
    if (plan.events.length === 0) {
        await ctx.reply(EmbedFormatter.info(`<@${args.discordUserId}> has no un-rewarded biome finds matching those filters.`));
        return;
    }

    const filterParts = [
        afterDate ? `since ${afterDate.toISOString().slice(0, 10)}` : null,
        args.biome ? formatBiomeName(args.biome) : args.category ? BIOME_CATEGORY_LABELS[args.category] : null,
    ].filter((p): p is string => p !== null);

    const { guildId, discordUserId } = args;

    // Titles echo `<@discordUserId>` - View payloads get NO_PINGS by default, so it shows without pinging.
    await ctx.open(
        {
            ...confirm({
                name: "biomehunt.recalculate-user",
                title: `Backfill Seeds/XP for <@${discordUserId}> in server \`${guildId}\`?`,
                fields: [
                    { label: "Events to backfill", value: String(plan.events.length) },
                    { label: "Seeds to grant", value: String(plan.totalSeeds) },
                    { label: "XP to grant", value: String(plan.totalXp) },
                    { label: "Filters", value: filterParts.length > 0 ? filterParts.join(", ") : "none" },
                    ...(plan.skippedUnknownCount > 0
                        ? [{ label: "Skipped (unknown biome)", value: String(plan.skippedUnknownCount) }]
                        : []),
                ],
                confirmLabel: "Backfill",
                cancelStyle: ButtonStyle.Secondary,
                onConfirm: async () => {
                    const updated = await applyUserRewardBackfill(user.id, plan);
                    logger.info(
                        `Backfilled ${plan.events.length} event(s) for user ${user.id} in guild ${guildId}: +${plan.totalSeeds} seeds, +${plan.totalXp} xp`,
                    );
                    return EmbedFormatter.success(
                        `Backfilled ${plan.events.length} event(s) for <@${discordUserId}>: +${plan.totalSeeds} 🌱, +${plan.totalXp} XP.\n` +
                            `New balance: ${updated.seeds} 🌱, ${updated.xp} XP.`,
                    );
                },
            }),
            allowed: ownerGuard,
        },
        undefined,
    );
}

interface RerollFlowerArgs {
    discordUserId: string;
    guildId: string | null;
}

/**
 * When `guild_id` is omitted, resolves it from the user's hunter profiles - only safe when they
 * have exactly one across every guild; ambiguous (or absent) otherwise, in which case the caller
 * must specify guild_id explicitly.
 */
async function resolveOwnerTargetGuild(discordUserId: string, guildId: string | null): Promise<{ guildId: string } | { error: string }> {
    if (guildId) return { guildId };

    const profiles = await getUsersByDiscordId(discordUserId);
    if (profiles.length === 0) return { error: `<@${discordUserId}> has no hunter profile in any server.` };
    if (profiles.length > 1) {
        return {
            error: `<@${discordUserId}> has profiles in multiple servers - specify \`guild_id\`: ${profiles
                .map(
                    (p) => `\`${p.guild_id}
        \``,
                )
                .join(", ")}
    .`,
        };
    }
    return { guildId: profiles[0].guild_id };
}

/**
 * Bot-owner-only Flower reroll - together with `/bh reroll`, the only two ways a user's Flower is
 * allowed to change once set (see `ensureFlower` in services/flower.service.ts, which reuses an existing Flower
 * rather than re-rolling it on setup/force-setup).
 */
async function runOwnerRerollFlower(
    args: RerollFlowerArgs,
    client: BotClient,
    replyPlain: (reply: FormattedReply) => Promise<unknown>,
): Promise<void> {
    const { discordUserId } = args;

    const resolved = await resolveOwnerTargetGuild(discordUserId, args.guildId);
    if ("error" in resolved) {
        await replyPlain(EmbedFormatter.error(resolved.error));
        return;
    }
    const { guildId } = resolved;

    if (!(await isFlagEnabled(guildId, "EXPERIMENT_WEBHOOK_FLOWERS"))) {
        await replyPlain(EmbedFormatter.error(`Flowers are off in server \`${guildId}\`. Turn them on there first, in \`/admin flags\`.`));
        return;
    }

    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user) {
        await replyPlain(EmbedFormatter.error(`<@${discordUserId}> has no profile in server \`${guildId}\`.`));
        return;
    }

    // A BiomeHuntError here (no macro channel, webhook gone) reaches the user through the framework.
    const { flower } = await rerollFlower(client, user.id);
    logger.info(`Rerolled Flower for user ${user.id} (guild ${guildId}): ${flower}`);
    await replyPlain(
        EmbedFormatter.success(
            `<@${discordUserId}>'s flower rerolled in server \`${guildId}\`: **${FLOWER_META[flower].label}** (${FLOWER_META[flower].rarity}).`,
        ),
    );
}

/** Injectable for `resolveSimulateBiomeTarget`'s tests - no DB, no Discord. */
export interface SimulateBiomeDeps {
    getUserByDiscordId: typeof getUserByDiscordId;
    getForwardConfig: typeof getForwardConfig;
    getDelayedForwardConfig: typeof getDelayedForwardConfig;
}

function defaultSimulateBiomeDeps(): SimulateBiomeDeps {
    return { getUserByDiscordId, getForwardConfig, getDelayedForwardConfig };
}

/**
 * Validates the preconditions for `/owner simulate-biome`, split out from `runSimulateBiome`
 * so its three error paths (unknown biome, no profile, no live or delayed forward configured) can be unit-tested
 * without a real Discord context or a database. The biome is checked first, and against
 * the biome registry directly rather than trusting the slash option's `choices` - a prefix invocation
 * isn't restricted to them (see `command-args.ts`: "Prefix does NOT enforce ... choices").
 */
export async function resolveSimulateBiomeTarget(
    guildId: string,
    discordUserId: string,
    biome: string,
    deps: SimulateBiomeDeps = defaultSimulateBiomeDeps(),
): Promise<{ userId: number; destinations: string }> {
    if (!isKnownBiome(biome)) throw new BiomeHuntError(`\`${biome}\` is not a known biome.`);

    const user = await deps.getUserByDiscordId(guildId, discordUserId);
    if (!user) throw new BiomeHuntError(`<@${discordUserId}> has no profile in this server.`);

    const [forward, delayed] = await Promise.all([deps.getForwardConfig(guildId, biome), deps.getDelayedForwardConfig(guildId, biome)]);
    if (!forward && !delayed)
        throw new BiomeHuntError(`No forward is configured for ${formatBiomeName(biome)} - set one with \`/admin forwarding\`.`);

    const destinations = [
        ...(forward ? [`forwarded to <#${forward.channel_id}>`] : []),
        ...(delayed ? [`delay-forwarded to <#${delayed.channel_id}> in ${delayed.delay_s}s`] : []),
    ].join(", ");
    return { userId: user.id, destinations };
}

/**
 * TESTING ONLY - fakes a biome find and runs it through the exact same forward pipeline
 * (`forwardBiome`) as a real one.
 *
 * `dry` (default true) bothers no one and changes nothing: no event is inserted, the forward
 * messages (live and delayed) ping nobody, and no community vote is opened (no vote/ballot rows) -
 * so the user's biome count, Seeds, XP and badges never change. With `dry:false` it inserts a
 * REAL `bh_activity_events` row (same insert as `activity.service.ts`) with the same
 * consequences as an actual find: it counts in stats, a non-rare biome is rewarded right away, and
 * a rare one is rewarded (or its event deleted) through the normal vote/review flow.
 */
async function runSimulateBiome(ctx: CommandContext): Promise<void> {
    if (!ctx.guild) throw new UserFacingError("Run this in a server.");
    const guild = ctx.guild;

    const biome = (ctx.args.getString("biome") ?? "GLITCHED").toUpperCase();
    if (ctx.args.getBoolean("network")) {
        await runSimulateNetworkMirror(ctx, guild, biome);
        return;
    }
    // Parsed before anything runs, so a typo'd id fails the command instead of half-running it.
    const rawRelays = ctx.args.getString("network_relays");
    const relayGuildIds = rawRelays ? parseRelayGuildIds(rawRelays) : null;
    const targetUser = (await ctx.args.getUser("user")) ?? ctx.user;
    const dryRun = ctx.args.getBoolean("dry") ?? true;

    const { userId, destinations } = await resolveSimulateBiomeTarget(guild.id, targetUser.id, biome);

    const now = new Date();
    let eventId: number | null = null;
    if (!dryRun) {
        eventId = await transaction((client) =>
            insertEventIfNew(client, userId, `sim-${newTraceRef()}`, biome, "simulated", "started", now),
        );
        if (eventId === null) throw new BiomeHuntError("Failed to create the simulated event - try again.");
        if (rewardsOnDetection(biome)) await grantBiomeReward(guild.id, userId, eventId, biome);
    }

    const parsed: ParsedEvent = { biome, macroType: "simulated", eventType: "started", eventTimestamp: now, serverLink: null };
    const jumpLink =
        ctx.raw.kind === "prefix"
            ? `https://discord.com/channels/${guild.id}/${ctx.raw.message.channelId}/${ctx.raw.message.id}`
            : `https://discord.com/channels/${guild.id}/${ctx.raw.interaction.channelId}`;

    await forwardBiome(ctx.client, guild.id, userId, parsed, eventId, jumpLink);
    const relayNote = relayGuildIds
        ? await relaySimulationToNetwork(ctx, guild, targetUser.id, biome, eventId, now, relayGuildIds, dryRun)
        : "";

    logger.info(`Simulated ${biome} for user ${userId} (guild ${guild.id}), ${dryRun ? "dry run" : `event ${eventId}`}`);
    const mode = dryRun ? "Dry run, no event was inserted" : `Event ID: \`#${eventId}\`.`;

    await ctx.reply({
        ...EmbedFormatter.success(`Simulated ${formatBiomeName(biome)} for <@${targetUser.id}> - ${destinations}.\n${mode}${relayNote}`),
        allowedMentions: NO_PINGS,
    });
}

async function renderStaleList(client: BotClient): Promise<FormattedReply> {
    const stale = await findStaleGuilds(client);
    if (!stale.length) return EmbedFormatter.plain("No stale servers - every server with hunting data still has the bot in it.");
    return EmbedFormatter.plain(`**${stale.length} stale server(s):**\n${formatGuildList(stale)}`);
}

/**
 * `guildId` given -> targets just that guild, whether it's stale or not (a general "wipe this
 * guild's hunting data" escape hatch). `guildId` omitted -> targets every stale guild at once,
 * with a SINGLE confirmation covering all of them - never one confirmation per guild.
 */
async function runStaleCleanup(ctx: CommandContext, client: BotClient, guildId: string | null): Promise<void> {
    const targets = guildId ? await getGuildDataSummary([guildId]) : await findStaleGuilds(client);

    if (!targets.length) {
        await ctx.reply(EmbedFormatter.info(guildId ? `Server \`${guildId}\` has no hunting data.` : "No stale servers to clean up."));
        return;
    }

    const totalUsers = targets.reduce((sum, g) => sum + g.user_count, 0);
    const totalChannels = targets.reduce((sum, g) => sum + g.macro_channel_count, 0);

    await ctx.open(
        {
            ...confirm({
                name: "biomehunt.stale-cleanup",
                title:
                    targets.length === 1
                        ? `Delete all hunting data for server \`${targets[0].guild_id}\`?`
                        : `Delete all hunting data for ${targets.length} stale server(s)?`,
                fields: [
                    { label: "Servers", value: targets.map((g) => g.guild_id).join(", ") },
                    { label: "Users tracked", value: String(totalUsers) },
                    { label: "Macro channels", value: String(totalChannels) },
                ],
                color: 0xda373c,
                confirmLabel: "Delete",
                confirmStyle: ButtonStyle.Danger,
                cancelStyle: ButtonStyle.Secondary,
                onConfirm: async () => {
                    const guildIds = targets.map((g) => g.guild_id);
                    const deleted = await deleteGuildData(guildIds);
                    await loadStaffRoles();
                    logger.info(`Deleted hunting data for ${deleted} guild(s): ${guildIds.join(", ")}`);
                    return EmbedFormatter.success(`Deleted hunting data for ${deleted} server(s).`);
                },
            }),
            allowed: ownerGuard,
        },
        undefined,
    );
}
