import type { FlagKey, GuildConfig, OwnerPerm } from "./types";

/** Temp voice tunables. */
export const settings = {
    accentColor: 0x5865f2,
    maxName: 100,
    maxReason: 200,
    /** Discord's own cap of channels in a server. */
    maxLimit: 500,
    maxEmptyDelayS: 300,
    /** How long a new channel waits for its owner's voice event before it can count as empty. */
    arrivalMs: 15_000,
    /** Longer than this, a block should be permanent. */
    maxBlockS: 365 * 86_400,
    /** Minimum time between two "can't create" notices to the same member. */
    refusedNoticeMs: 10 * 60_000,
    antispam: {
        channels: 5,
        windowMs: 10 * 60_000,
        /** A channel that emptied within this time of its creation is short-lived. */
        shortLivedMs: 60_000,
        blockMs: 30 * 60_000,
        reason: "Created 5 short-lived channels in 10 minutes",
    },
} as const;

export interface FlagDefinition {
    default: boolean;
    on: string;
    off: string;
}

export const FLAGS: Record<FlagKey, FlagDefinition> = {
    COPY_GENERATOR: {
        default: true,
        on: "New channels copy the generator's permissions, user limit and bitrate.",
        off: "New channels follow their category's permissions, with no user limit.",
    },
    PASS_OWNERSHIP: {
        default: true,
        on: "When the owner leaves, the member who has been there the longest becomes the owner.",
        off: "The owner stays the owner after leaving, and goes back there when they join a generator at their limit.",
    },
    OWNER_PERMS: {
        default: true,
        on: "The owner gets extra permissions in their own channel.",
        off: "The owner has the same permissions as everyone else.",
    },
    ANTISPAM: {
        default: true,
        on: "Members who create 5 channels in 10 minutes and leave each within a minute are blocked for 30 minutes.",
        off: "Only staff can block members.",
    },
    BLOCK_LINKS_IN_NAMES: {
        default: true,
        on: "Names with links or server invites are refused, and a display name with one is replaced by the username.",
        off: "Any name is accepted.",
    },
    STAFF_BYPASS: {
        default: true,
        on: "Members with Manage Channels ignore the limits and Antispam.",
        off: "The limits and Antispam apply to everyone.",
    },
    CLOSE_ON_BLOCK: {
        default: false,
        on: "Blocking a member also deletes the channel they own.",
        off: "Blocking a member keeps their current channel open until it empties.",
    },
    LOG_CHANNELS: {
        default: false,
        on: "Created and deleted channels and owner changes are also posted in the alert channel.",
        off: "Only blocks and channels I couldn't create are posted there.",
    },
};

/** What each choice of OWNER_PERMS does, where its name alone doesn't warn enough. */
export const OWNER_PERM_CHOICES: Record<OwnerPerm, string | null> = {
    MoveMembers: "Disconnect members from the channel",
    SetVoiceChannelStatus: null,
    ManageMessages: "Delete messages in the channel's chat",
    PrioritySpeaker: null,
    MuteMembers: "Muted members stay muted in every channel",
    DeafenMembers: "Deafened members stay deafened in every channel",
    ManageChannels: "Also lets the owner rename and delete the channel",
};

export const FLAG_KEYS = Object.keys(FLAGS) as FlagKey[];

/** The permissions a channel's owner gets now; none while OWNER_PERMS is off. */
export function ownerPerms(config: GuildConfig): OwnerPerm[] {
    return flagOn(config, "OWNER_PERMS") ? config.owner_perms : [];
}

export function flagOn(config: Pick<GuildConfig, "flags">, key: FlagKey): boolean {
    return config.flags[key] ?? FLAGS[key].default;
}

/** What a server without a saved row uses. Keep in step with the column defaults in migrations.ts. */
export function defaultConfig(guildId: string): GuildConfig {
    return {
        guild_id: guildId,
        member_limit: 1,
        server_limit: 20,
        empty_delay_s: 0,
        name_mode: "members",
        name_template: "{user_display}'s channel",
        alert_channel_id: null,
        flags: {},
        owner_perms: ["MoveMembers", "SetVoiceChannelStatus"],
    };
}
