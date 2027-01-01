import { UserFacingError } from "@/define";
import type { PauseEndReason } from "./repository/pauses.repository";

export type ActivityStatus = "active" | "idle" | "inactive";

/** Hardcoded biome grouping, used to quick-select "all biomes in category X" wherever biomes are configured. */
/** `admin` = admin-spawned biomes: tracked for stats and forwards only - no Seeds/XP, no vote, not in the Network. */
export type BiomeCategory = "biome" | "weather" | "rare" | "event" | "admin";

export type RoleJobAction = "add" | "remove";
/** What a role is given for. A staff role needs an Administrator's approval for each (see `role-approval.service`). */
/** A log entry kept because it couldn't be posted, see `guildLog`. */
export interface HeldLogRow {
    id: number;
    guild_id: string;
    title: string;
    body: string;
    footer: string | null;
    dedup_key: string | null;
    created_at: Date;
}

export type RoleUse = "status" | "quota" | "badge" | "shop";
export type QuotaRoleMode = "F" | "RW";

/** A biome key (the biome badge of a biome with `hasBadge` - see `BiomeMeta`), `INFINITY_GAUNTLET` or the bot-triggered `DELETED`. */
export type Badge = string;

export type FlagName =
    | "REPORT_SESSION_ON_END"
    | "PING_ON_QUOTA_MET"
    | "CLEAR_PROFILE_ON_AUTODELETE"
    | "AUTO_DELETE_ENABLED"
    | "EXPERIMENT_WEBHOOK_FLOWERS"
    | "EXPERIMENT_BIOME_ECONOMY"
    | "REPORT_FAKE_FINDS"
    | "RARE_COUNT_IN_CHANNEL_NAME"
    | "WARN_MACRO_PROBLEMS"
    | "QUICK_JOIN_BUTTON";

/**
 * Thrown for expected, user-facing failures (bad input, missing config, etc).
 * Command handlers show its message verbatim instead of the generic failure quip.
 */
export class BiomeHuntError extends UserFacingError {}

export interface GuildConfigRow {
    guild_id: string;
    session_gap_threshold_s: number;
    idle_threshold_s: number;
    inactive_threshold_s: number;
    auto_create_categories: boolean;
    /** Hours-after-inactive threshold (in seconds) for auto-delete - always set; whether it's actually acted on is gated by the AUTO_DELETE_ENABLED flag, not by this being null. */
    delete_inactive_after_s: number;
    counter_channel_id: string | null;
    counter_message_id: string | null;
    /** Channel where the bot posts problems and fake finds; null = off. */
    log_channel_id: string | null;
    quota_eval_hour_utc: number;
    quota_last_evaluated_date: Date | null;
    created_at: Date;
    updated_at: Date;
}

export interface GuildCategoryRow {
    id: number;
    guild_id: string;
    discord_category_id: string;
    is_enabled: boolean;
}

export interface GuildRolesConfig {
    active: string | null;
    idle: string | null;
    inactive: string | null;
}

/** What a staff role opens: every menu, or the moderation ones. */
export type StaffLevel = "admin" | "mod";

/** The server's staff roles, by level. */
export type StaffRoles = Record<StaffLevel, string[]>;

export interface UserRow {
    id: number;
    guild_id: string;
    discord_user_id: string;
    current_status: ActivityStatus;
    last_activity_at: Date | null;
    /** Active at least until this, because a timed biome started (see activity.service.ts). */
    activity_grace_until: Date | null;
    /** The timed biome that set `activity_grace_until` - its Ended clears the grace. */
    activity_grace_biome: string | null;
    paused_at: Date | null;
    /** When the auto-delete clock last restarted (a pause ended). */
    auto_delete_clock_from: Date | null;
    created_at: Date;
    seeds: number;
    xp: number;
    /** Sticks to the user, not the macro channel - survives soft-delete/reset-channel. Only
     * `/bh reroll` and `/owner reroll-flower` are allowed to change it once set. */
    flower: string | null;
    webhook_regenerated_at: Date | null;
    /** When they left the server (`LEFT_AT_UNKNOWN` if nobody saw it) - `null` while they are in it. */
    left_at: Date | null;
}

export interface UserMacroChannelRow {
    id: number;
    user_id: number;
    channel_id: string;
    webhook_id: string;
    /** Encrypted. `null`: another bot made the webhook, and Discord only shows the URL to its maker. */
    webhook_url: string | null;
    created_at: Date;
    name_badges: string;
    name_renamed_at: Date | null;
}

export interface BiomeRewardRow {
    event_id: number;
    user_id: number;
    biome: string;
    seeds_awarded: number;
    xp_awarded: number;
    badge_awarded: Badge | null;
    awarded_at: Date;
}

export interface ActivitySessionRow {
    id: number;
    user_id: number;
    started_at: Date;
    ended_at: Date;
    duration_seconds: number;
    /** False when a pause that does not count made this session. */
    counted: boolean;
}

export interface QuotaRoleRow {
    id: number;
    guild_id: string;
    role_id: string;
    mode: QuotaRoleMode;
    quota_target_seconds: number;
    quota_window_hours: number;
    access_duration_days: number | null;
    created_at: Date;
    updated_at: Date;
}

/** The macro time every member needs each fixed week. It only informs: nobody is removed for missing it. */
export interface WeeklyMinimum {
    guild_id: string;
    target_seconds: number;
    /** 0 = Sunday. */
    close_day_utc: number;
    close_hour_utc: number;
    exempt_role_ids: string[];
    exempt_user_ids: string[];
    remind: boolean;
    next_close_at: Date;
    /** This week's reminder went out, or was skipped. */
    reminded: boolean;
}

export interface UserQuotaRoleRow {
    user_id: number;
    quota_role_id: number;
    granted_at: Date;
    expires_at: Date | null;
}

export interface GuildBadgeRoleRow {
    guild_id: string;
    badge: Badge;
    role_id: string;
}

export interface UserBadgeRow {
    user_id: number;
    badge: Badge;
    awarded_at: Date;
}

export interface UserFlowerRow {
    user_id: number;
    flower: string;
    times: number;
    first_at: Date;
    last_at: Date;
}

export interface BiomeForwardRow {
    guild_id: string;
    biome: string;
    channel_id: string;
    role_id: string | null;
}

/** `bh_biome_delayed_forwards` - a `BiomeForwardRow` sent `delay_s` seconds after the find. */
export interface BiomeDelayedForwardRow extends BiomeForwardRow {
    delay_s: number;
}

/**
 * A rare-biome forward's community vote (`bh_biome_votes`). `OPEN` is the only non-final state -
 * every other value is terminal for the community, though an admin can still override one later
 * via `/vote review`, re-editing the forward message again with the new outcome.
 * `NO_VOTES` and `TIE` are distinct: 0×0 is "no votes", not a tie - a tie requires at least one
 * vote on each side.
 */
export enum VoteStatus {
    OPEN = "open",
    NO_VOTES = "no_votes",
    TIE = "tie",
    COMMUNITY_REAL = "community_real",
    COMMUNITY_FAKE = "community_fake",
    ADMIN_CONFIRMED = "admin_confirmed",
    ADMIN_DENIED = "admin_denied",
}

/** A single ballot's choice (`bh_biome_vote_ballots.choice`) - also doubles as an admin's decisive click. */
export enum VoteChoice {
    REAL = "real",
    FAKE = "fake",
}

export interface BiomeVoteRow {
    /** Short random code (like a trace `ref`) - shown on the message, never sequential/guessable. */
    id: string;
    guild_id: string;
    /** `null` once the event is removed (ON DELETE SET NULL, e.g. an admin's count correction) - the vote/ballots survive; `applyOutcome` skips any grant/revert once this is null. */
    event_id: number | null;
    /** `bh_users.id` of the finder - barred from casting a community ballot on their own find (an admin can still decide it). */
    finder_user_id: number;
    /** The forward/vote message's own identity - needed to fetch and re-edit it after a restart. */
    channel_id: string;
    message_id: string;
    biome: string;
    /** The forward message's own render inputs, captured at open time - never re-derived later (a forward config can change mid-vote; the macro's server link isn't stored anywhere else). */
    role_id: string | null;
    server_link: string | null;
    jump_link: string;
    find_count: number | null;
    /** The rest of the forward card's render inputs - `null` on votes opened before the card redesign. */
    finder_discord_id: string | null;
    server_find_count: number | null;
    last_seen_in_server_at: Date | null;
    /** When a fake-find report was sent for this vote - the once-per-vote guard. */
    fake_reported_at: Date | null;
    /** The delayed forward of the same find, once sent - its role differs from the live post's. */
    delayed_channel_id: string | null;
    delayed_message_id: string | null;
    delayed_role_id: string | null;
    status: VoteStatus;
    /** Discord id of the deciding admin - set only for admin_confirmed/admin_denied. */
    decided_by: string | null;
    closes_at: Date;
    created_at: Date;
    decided_at: Date | null;
}

/** The Real/Fake buttons on a regular forward - never closes, decides or rewards anything (`bh_casual_votes`). */
export interface CasualVoteRow {
    id: string;
    guild_id: string;
    channel_id: string;
    message_id: string;
    biome: string;
    /** The forward's render inputs, captured when it was sent - every edit rebuilds the same card. */
    role_id: string | null;
    server_link: string | null;
    jump_link: string;
    finder_discord_id: string | null;
    find_count: number | null;
    server_find_count: number | null;
    created_at: Date;
}

export interface BiomeVoteBallotRow {
    vote_id: string;
    /** Raw Discord user id (not `bh_users.id`) - a voter need not have a hunter profile. */
    user_id: string;
    choice: VoteChoice;
    /** True once the voter switched their choice - they can't switch again. */
    changed: boolean;
    created_at: Date;
}

export interface RoleJobRow {
    id: number;
    guild_id: string;
    /** Null once the member's profile was deleted. */
    user_id: number | null;
    discord_user_id: string | null;
    role_id: string;
    action: RoleJobAction;
    /** What an "add" is for. Null on removals, and on jobs from before this was stored. */
    role_use: RoleUse | null;
    retry_count: number;
    execute_after: Date;
    processed: boolean;
    created_at: Date;
}

/** A user's activity grace: they count as active until `until`, because `biome` (a timed biome) started. */
export interface ActivityGrace {
    until: Date | null;
    biome: string | null;
}

export interface ParsedEvent {
    biome: string | null;
    macroType: string | null;
    eventType: "started" | "ended" | null;
    eventTimestamp: Date | null;
    serverLink: string | null;
}

/**
 * A guild's place in the Network (`bh_network_guilds.status`). The row outlives a leave, removal
 * or rejection (back to `none`) so a rejoin starts with the old config pre-filled.
 */
export enum NetworkStatus {
    NONE = "none",
    PENDING = "pending",
    MEMBER = "member",
}

export interface NetworkGuildRow {
    guild_id: string;
    status: NetworkStatus;
    /** Put in by the bot owner without the checklist - always receives, exempt from the activity alert, publishes only if eligible. */
    forced: boolean;
    network_channel_id: string | null;
    staff_channel_id: string | null;
    staff_role_id: string | null;
    announce_role_id: string | null;
    invite_url: string | null;
    requested_at: Date | null;
    approved_at: Date | null;
    /** Discord id of the bot owner who last approved, rejected, removed or forced it. */
    decided_by: string | null;
    /** Consecutive daily activity checks below the minimum (Phase 4) - the owner is alerted when it reaches 2. */
    low_activity_checks: number;
    last_activity_check: Date | null;
    created_at: Date;
    updated_at: Date;
}

export type NetworkBanKind = "guild" | "user";

export interface NetworkPingRow {
    guild_id: string;
    biome: string;
    role_id: string;
}

export type NetworkPostStatus = "pending" | "publishing" | "published" | "discarded";
/**
 * What a ballot click did: a first vote, a switch to the other choice (allowed once), the same
 * choice again (nothing to do), a second switch (refused), or nothing because the vote closed.
 */
export type BallotWriteResult = "inserted" | "changed" | "unchanged" | "change_locked" | "closed";

export type NetworkVoteStatus = "open" | "real" | "fake" | "inconclusive";

/** A Network Post (`bh_network_posts`) - see the migration for the render-snapshot rule. */
export interface NetworkPostRow {
    id: string;
    origin_guild_id: string;
    origin_name: string;
    origin_icon_url: string | null;
    invite_url: string | null;
    event_id: number | null;
    finder_discord_id: string;
    biome: string;
    server_link: string;
    server_code: string;
    /** An owner's test relay (`simulate-biome network_relays:true`) - marked as a test, never pings, never votes. */
    simulated: boolean;
    /** A test post's only destinations (`network_relays`) - `null` on real posts, which go to every member. */
    relay_guild_ids: string[] | null;
    status: NetworkPostStatus;
    publish_at: Date;
    published_at: Date | null;
    vote_status: NetworkVoteStatus;
    vote_closes_at: Date | null;
    vote_closed_by: string | null;
    /** The bot owner who decided the vote with a click - `null` when the ballots decided it. */
    vote_decided_by: string | null;
    created_at: Date;
}

export interface NetworkMirrorRow {
    post_id: string;
    guild_id: string;
    channel_id: string;
    message_id: string;
    /** The ping role this Mirror was sent with - kept so the vote-close edit still shows it. */
    role_id: string | null;
}

export interface NetworkBallotRow {
    post_id: string;
    discord_user_id: string;
    guild_id: string;
    choice: VoteChoice;
    /** True once the voter switched their choice - they can't switch again. */
    changed: boolean;
    created_at: Date;
}

export type NetworkAlertKind = "fake_verdict" | "multi_macro" | "low_activity";

export interface NetworkAlertRow {
    id: number;
    kind: NetworkAlertKind;
    guild_id: string | null;
    discord_user_id: string | null;
    post_id: string | null;
    details: string;
    notified: boolean;
    created_at: Date;
}

/** One rare-biome find with its newest local vote - fake finds included (the history lists them on purpose). */
/** A rare find with its finder - what the server-wide rare stats read. */
export interface GuildRareFind extends RareFind {
    /** The finder's `bh_users` id. */
    userId: number;
    discordUserId: string;
}

/** A session that holds at least one rare find. */
export interface RareSession {
    id: number;
    userId: number;
    startedAt: Date;
    endedAt: Date;
}

export interface RareFind {
    /** `null` for an old Deny, when the event was deleted with the vote. */
    eventId: number | null;
    biome: string;
    /** `received_at`, or the vote's `created_at` when the event is gone. */
    at: Date;
    /** The event's Discord message id - `null` for `adm-` ids and gone events. */
    macroMessageId: string | null;
    macroChannelId: string | null;
    vote: {
        id: string;
        status: VoteStatus;
        decidedBy: string | null;
        channelId: string;
        messageId: string;
        jumpLink: string;
        real: number;
        fake: number;
    } | null;
}

export type ShopItemKind = "manual" | "role" | "timed_role";
export type PurchaseStatus = "pending" | "delivered" | "refunded";

export interface ShopRow {
    guild_id: string;
    open: boolean;
    sales_channel_id: string | null;
}

export interface ShopItemRow {
    id: number;
    guild_id: string;
    name: string;
    description: string | null;
    emoji: string | null;
    image_url: string | null;
    price: number;
    kind: ShopItemKind;
    role_id: string | null;
    duration_s: number | null;
    stock: number | null;
    max_per_member: number | null;
    sort_order: number;
    removed_at: Date | null;
}

/** One purchase. Name, emoji, price, kind and role are snapshots taken at buy time, so later item edits never change history. */
export interface PurchaseRow {
    id: number;
    code: string;
    guild_id: string;
    item_id: number;
    /** NULL once the buyer's profile was wiped. */
    user_id: number | null;
    buyer_discord_id: string;
    item_name: string;
    item_emoji: string | null;
    price: number;
    kind: ShopItemKind;
    role_id: string | null;
    duration_s: number | null;
    role_ends_at: Date | null;
    /** Timed only: when this purchase's own window starts; it ends `duration_s` later. */
    role_window_start: Date | null;
    status: PurchaseStatus;
    refund_reason: "role_failed" | null;
    decided_by: string | null;
    decided_at: Date | null;
    post_channel_id: string | null;
    post_message_id: string | null;
    created_at: Date;
}

/** The admin-editable fields of a shop item. */
export type ShopItemFields = Pick<
    ShopItemRow,
    "name" | "description" | "emoji" | "image_url" | "price" | "kind" | "role_id" | "duration_s" | "stock" | "max_per_member"
>;

/** One thing an admin did to a member (`bh_member_log`), with what it changed. */
export type MemberLogEntry =
    | { kind: "seeds_xp"; detail: { seeds: number; xp: number } }
    | { kind: "badge_given" | "badge_taken"; detail: { badge: string } }
    | { kind: "finds_changed"; detail: { biome: string; from: number; to: number } }
    | { kind: "sessions_deleted"; detail: { count: number } }
    | { kind: "reset"; detail: { sessions: number; finds: number; badges: number; seeds: number; xp: number } }
    | { kind: "paused"; detail: { message: string; count: boolean } }
    | { kind: "unpaused"; detail: { reason: PauseEndReason } }
    | {
          kind: "auto_delete_paused" | "auto_delete_resumed" | "channel_set_up" | "unlinked" | "deleted_everything";
          detail: Record<string, never>;
      };

export type MemberLogRow = MemberLogEntry & {
    /** BIGSERIAL - pg returns it as a string. */
    id: string;
    guild_id: string;
    discord_user_id: string;
    /** The admin who did it - `null` when the bot did it on its own. */
    by_discord_id: string | null;
    created_at: Date;
};

/** Which kind of vote a `bh_vote_history` row is about. */
export type VoteHistoryKind = "local" | "network";

/** One result change of a vote (`bh_vote_history`). */
export interface VoteHistoryRow {
    /** BIGSERIAL - pg returns it as a string. */
    id: string;
    kind: VoteHistoryKind;
    /** `bh_biome_votes.id` for `local`, `bh_network_posts.id` for `network`. */
    vote_id: string;
    /** A `VoteStatus` for `local`, a Network vote status for `network`. */
    from_status: string;
    to_status: string;
    /** The admin or owner who changed it - `null` when the ballots decided it. */
    by_discord_id: string | null;
    created_at: Date;
}
