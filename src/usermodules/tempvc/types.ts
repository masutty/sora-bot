import { UserFacingError } from "@/define";

/** Who names new channels: each member, or the server's template. */
export type NameMode = "members" | "server";

/** A permission staff can give the owner of a channel, in that channel only. */
export type OwnerPerm =
    | "MoveMembers"
    | "SetVoiceChannelStatus"
    | "ManageMessages"
    | "PrioritySpeaker"
    | "MuteMembers"
    | "DeafenMembers"
    | "ManageChannels";

export type FlagKey =
    | "COPY_GENERATOR"
    | "PASS_OWNERSHIP"
    | "OWNER_PERMS"
    | "ANTISPAM"
    | "BLOCK_LINKS_IN_NAMES"
    | "STAFF_BYPASS"
    | "CLOSE_ON_BLOCK"
    | "LOG_CHANNELS";

export interface GuildConfig {
    guild_id: string;
    /** Channels one member can own; null = no limit. */
    member_limit: number | null;
    /** Open channels in the server; null = no limit. */
    server_limit: number | null;
    empty_delay_s: number;
    name_mode: NameMode;
    name_template: string;
    alert_channel_id: string | null;
    /** Only the flags changed from their default. Read with `flagOn`. */
    flags: Partial<Record<FlagKey, boolean>>;
    /** What OWNER_PERMS gives the owner. */
    owner_perms: OwnerPerm[];
}

export interface GeneratorRow {
    channel_id: string;
    guild_id: string;
}

export interface ChannelRow {
    channel_id: string;
    guild_id: string;
    owner_id: string;
    /** Who joined the generator. Never changes, unlike the owner. */
    creator_id: string;
    /** The `{number}` it holds while open. */
    number: number;
    created_at: Date;
}

export interface NameRow {
    user_id: string;
    name: string;
}

export interface BlockRow {
    guild_id: string;
    user_id: string;
    reason: string | null;
    /** Null = Antispam. */
    blocked_by: string | null;
    /** Null = permanent. */
    expires_at: Date | null;
    /** Whether the member was already told about this block. */
    notified: boolean;
}

/** Carries a message that is safe to show the user as is. */
export class TempVcError extends UserFacingError {}
