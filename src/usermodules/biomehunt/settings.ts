/**
 * Biome Hunt tunables - how the module *behaves* (timing, limits), never what the game *is*
 * (that lives in constants/). Changing a value here must never change a game rule.
 * Framework-wide UI defaults (view/confirm timeouts) belong in `@/config`, not here.
 */
export const settings = {
    workers: {
        statusTickMs: 30_000,
        roleTickMs: 2_000,
        counterTickMs: 5 * 60 * 1000,
        voteCloseTickMs: 5_000,
        networkPublishTickMs: 2_000,
        networkVoteCloseTickMs: 5_000,
        networkDailyTickMs: 60 * 60 * 1000,
        channelNameTickMs: 60_000,
        shopRolesTickMs: 60_000,
        weeklyMinimumTickMs: 60_000,
    },
    /**
     * What each worker takes from a list shared by every server, per tick: `perGuild` rows of one server, `total` in all,
     * `guildsAtOnce` servers side by side. An item past `timeoutMs` no longer holds the others up, and one that fails
     * waits `retryFirstMs`, then longer each time.
     */
    queues: {
        votes: { perGuild: 5, total: 50, guildsAtOnce: 5, timeoutMs: 20_000, retryFirstMs: 10_000, retryMaxMs: 5 * 60_000 },
        roleJobs: { perGuild: 5, total: 25, guildsAtOnce: 5, timeoutMs: 20_000, retryFirstMs: 5_000, retryMaxMs: 5 * 60_000 },
        /** Retries stay short: a post that is `publishStaleMs` late is dropped. */
        networkPosts: { perGuild: 5, total: 25, guildsAtOnce: 3, timeoutMs: 60_000, retryFirstMs: 5_000, retryMaxMs: 30_000 },
        networkVotes: { perGuild: 5, total: 25, guildsAtOnce: 3, timeoutMs: 60_000, retryFirstMs: 10_000, retryMaxMs: 5 * 60_000 },
        /** Only the database, so a bigger share. */
        pauses: { perGuild: 20, total: 200, guildsAtOnce: 5, timeoutMs: 10_000, retryFirstMs: 30_000, retryMaxMs: 10 * 60_000 },
        shopRoles: { perGuild: 10, total: 100, guildsAtOnce: 5, timeoutMs: 20_000, retryFirstMs: 10 * 60_000, retryMaxMs: 60 * 60_000 },
        /** One row per server. A big member list takes a while to load. */
        weeklyMinimum: { total: 25, guildsAtOnce: 3, timeoutMs: 2 * 60_000, retryFirstMs: 5 * 60_000, retryMaxMs: 60 * 60_000 },
        counters: { guildsAtOnce: 5, timeoutMs: 20_000, retryFirstMs: 5 * 60_000, retryMaxMs: 30 * 60_000 },
        networkDaily: { guildsAtOnce: 3, timeoutMs: 60_000, retryFirstMs: 30 * 60_000, retryMaxMs: 60 * 60_000 },
        dailyRewards: { guildsAtOnce: 3, timeoutMs: 60_000, retryFirstMs: 60_000, retryMaxMs: 30 * 60_000 },
        /** Every member is looked at each tick, so nothing is left for later here. */
        status: { guildsAtOnce: 5, timeoutMs: 30_000, retryFirstMs: 30_000, retryMaxMs: 10 * 60_000 },
    },
    activity: {
        /** The shortest times `/admin settings` takes. A lower one stored before counts as this. */
        minGapS: 5 * 60,
        minIdleS: 5 * 60,
        minInactiveS: 3600,
    },
    roleJobs: {
        /** A staff role nobody approved is looked at again after this. */
        heldRetryMs: 24 * 3_600_000,
        /** Finished jobs are kept this long, and deleted at most `purgeBatch` at a time. */
        keepFinishedMs: 7 * 86_400_000,
        purgeEveryMs: 10 * 60_000,
        purgeBatch: 5000,
    },
    autoDelete: {
        /** The bot being off longer than this hides real activity, so every member's delete delay starts over. Above an ordinary restart or deploy. */
        maxOfflineS: 30 * 60,
        /** When Discord refuses to delete a macro channel, try again after this. */
        retryMs: 60 * 60_000,
    },
    channelName: {
        /** Discord allows 2 renames per channel per 10 minutes - one per 6 keeps a margin under it. */
        minRenameGapMs: 6 * 60_000,
        /** Renames across all servers in one tick, so turning the flag on in a big server never bursts. Servers take turns. */
        maxRenamesPerTick: 5,
        /** discord.js waits out a channel's rename limit; the other servers don't. */
        renameWaitMs: 15_000,
    },
    votes: {
        /** How long a rare-biome community vote stays open before `closeDueVotes` resolves it - until an owner sets another (`/owner vote-duration`). */
        windowMs: 60_000,
    },
    merchant: {
        /** The same merchant from the same member inside this window is one arrival (macros report it more than once). */
        dedupWindowS: 180,
    },
    webhook: {
        /** A member can regenerate their macro webhook once in this window. */
        regenerationCooldownS: 24 * 3600,
    },
    heldLogs: {
        /** Problems kept for `/admin logs` while a server has no log channel that works. */
        perGuild: 50,
        titleChars: 100,
        bodyChars: 500,
    },
    macroLog: {
        /** A macro the bot doesn't know is logged once per channel in this time, cut to `maxChars`. */
        unknownEveryMs: 60 * 60_000,
        maxChars: 200,
    },
    rareFinds: {
        /** `/bh rare-finds` goes back this far. */
        history: 500,
    },
    macroWarning: {
        /** Webhook embeds without a readable biome start, and the time they must span, before the member is warned - both, so a webhook test or a macro that just started never is. */
        minUnreadEmbeds: 10,
        minSpanS: 3600,
    },
    delayedForward: {
        /** The only delays `/admin forwarding` offers - past 60s a delayed ping loses its point. */
        delayChoicesS: [5, 10, 15, 20, 25, 30, 45, 60],
    },
    network: {
        /** Macro time inside the window for a member to count as active - eligibility and (Phase 4) the activity alert. */
        activeMemberMinSeconds: 5 * 3600,
        activeMemberWindowDays: 7,
        minActiveMembers: 3,
        /** The server card's second, longer window (shown to the owner on a join request). */
        cardLongWindowDays: 30,
        /** Extra wait after the origin's own local post, so its members get first go at the private server. */
        homeAdvantageS: { GLITCHED: 10, DREAMSPACE: 10, SINGULARITY: 30, CYBERSPACE: 30 } as Readonly<Record<string, number>>,
        /** A pending Network Post this late (e.g. the bot was down) is dropped - the biome is likely over. */
        publishStaleMs: 2 * 60_000,
        /** Mirrors of one post sent at once - discord.js still queues them under the global rate limit. */
        publishConcurrency: 10,
        /** One server's channel holds the rest of a post or a result up at most this long. */
        mirrorWaitMs: 10_000,
        /** Same user + same biome from another server inside this window is Multi Macro; same private server is a duplicate. */
        dedupWindowMs: 2 * 60_000,
        /** How long a Network vote stays open, counted from the last Mirror sent - until an owner sets another (`/owner vote-duration`). */
        voteWindowMs: 60_000,
        /** Asking to join again inside this window doesn't DM the owners again. The request still shows in `/network-admin`. */
        ownerNoticeEveryMs: 24 * 3_600_000,
        /** Daily activity checks in a row below the minimum before the owner is alerted. */
        lowActivityChecksToAlert: 2,
        /** UTC hour the daily Multi Macro digest DM goes out. */
        digestHourUtc: 12,
    },
    ui: {
        rerollIdleMs: 20_000,
        quotaReplyTimeoutMs: 60_000,
    },
    diagnostics: {
        /** Above this, `loadProfileData`'s DB round-trip is the likely bottleneck for a "profile felt slow" complaint - as opposed to Discord API slowness on the button clicks. */
        slowProfileLoadMs: 500,
    },
} as const;
