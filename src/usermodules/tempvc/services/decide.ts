import { flagOn } from "../settings";
import type { BlockRow, ChannelRow, GuildConfig } from "../types";

export type Decision =
    | { kind: "blocked"; block: BlockRow }
    | { kind: "existing"; channelId: string }
    | { kind: "server_full" }
    | { kind: "create" };

export interface DecideInput {
    config: GuildConfig;
    block: BlockRow | null;
    /** The member's open channels. */
    owned: ChannelRow[];
    /** Open channels in the server. */
    guildCount: number;
    isStaff: boolean;
}

/** What happens when a member joins a generator. */
export function decide({ config, block, owned, guildCount, isStaff }: DecideInput): Decision {
    if (block) return { kind: "blocked", block };
    if (isStaff && flagOn(config, "STAFF_BYPASS")) return { kind: "create" };
    if (config.member_limit !== null && owned.length >= config.member_limit) {
        const newest = [...owned].sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0];
        if (newest) return { kind: "existing", channelId: newest.channel_id };
    }
    if (config.server_limit !== null && guildCount >= config.server_limit) return { kind: "server_full" };
    return { kind: "create" };
}
