import { ContainerBuilder, MessageFlags, type MessageMentionOptions } from "discord.js";
import { NO_PINGS, unix } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { flagOn, settings } from "../settings";
import type { BlockRow, GuildConfig } from "../types";
import type { MemberInfo } from "./gateway";

const logger = new Logger("tempvc");

const RED = 0xda373c;
const YELLOW = 0xf0b232;

export interface NoticePayload {
    components: ContainerBuilder[];
    flags: MessageFlags.IsComponentsV2;
    allowedMentions: MessageMentionOptions;
}

export interface NotifierDeps {
    guildName(guildId: string): string;
    dm(userId: string, payload: NoticePayload): Promise<void>;
    send(channelId: string, payload: NoticePayload): Promise<void>;
    now(): number;
}

/** Messages the module sends on its own. None of them ever rejects: a notice must not undo what it reports. */
export interface Notifier {
    blocked(member: MemberInfo, generatorId: string, block: BlockRow): Promise<void>;
    refused(member: MemberInfo, generatorId: string, reason: "server_full" | "failed"): Promise<void>;
    antispamBlock(config: GuildConfig, userId: string, until: Date): Promise<void>;
    /** Tells staff that a channel could not be created, without repeating it for every member who tries. */
    failure(config: GuildConfig, userId: string, generatorId: string): Promise<void>;
    /** Anything else staff should see in the alert channel. */
    alert(config: GuildConfig, text: string): Promise<void>;
    /** Everyday events, posted only with LOG_CHANNELS on. */
    log(config: GuildConfig, text: string): Promise<void>;
}

function notice(text: string, color: number, allowedMentions: MessageMentionOptions = NO_PINGS): NoticePayload {
    return {
        components: [new ContainerBuilder().setAccentColor(color).addTextDisplayComponents((td) => td.setContent(text))],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions,
    };
}

export function createNotifier(deps: NotifierDeps): Notifier {
    const lastRefused = new Map<string, number>();
    const lastFailure = new Map<string, number>();

    /** Whether `key` was last let through long enough ago; if so, counts this as the new last time. */
    function due(last: Map<string, number>, key: string): boolean {
        const at = last.get(key);
        if (at !== undefined && deps.now() - at < settings.refusedNoticeMs) return false;
        last.set(key, deps.now());
        return true;
    }

    /** By DM, or in the generator's own chat with a mention when their DMs are closed. */
    async function tell(member: MemberInfo, generatorId: string, text: string): Promise<void> {
        try {
            await deps.dm(member.id, notice(text, RED));
        } catch {
            await deps
                .send(generatorId, notice(`<@${member.id}> ${text}`, RED, { users: [member.id] }))
                .catch((err: unknown) => logger.warn(`Could not tell ${member.id}: ${String(err)}`));
        }
    }

    async function post(config: GuildConfig, text: string, color: number): Promise<void> {
        if (!config.alert_channel_id) return;
        await deps
            .send(config.alert_channel_id, notice(text, color))
            .catch((err: unknown) => logger.warn(`Could not post in alert channel ${config.alert_channel_id}: ${String(err)}`));
    }

    return {
        blocked(member, generatorId, block) {
            const until = block.expires_at ? ` until <t:${unix(block.expires_at)}:f>` : "";
            const reason = block.reason ? `\n**Reason:** ${block.reason}` : "";
            return tell(member, generatorId, `You can't create voice channels in **${deps.guildName(member.guildId)}**${until}.${reason}`);
        },

        async refused(member, generatorId, reason) {
            if (!due(lastRefused, `${member.guildId}:${member.id}`)) return;
            const guild = deps.guildName(member.guildId);
            await tell(
                member,
                generatorId,
                reason === "server_full"
                    ? `**${guild}** has reached its limit of temporary voice channels. Try again when one closes.`
                    : `I couldn't create your voice channel in **${guild}**. Tell the server's staff if it keeps happening.`,
            );
        },

        async failure(config, userId, generatorId) {
            if (!config.alert_channel_id || !due(lastFailure, config.guild_id)) return;
            await post(config, `I couldn't create a channel for <@${userId}> from <#${generatorId}>. Check my permissions there.`, RED);
        },

        alert: (config, text) => post(config, text, YELLOW),

        antispamBlock(config, userId, until) {
            const { channels, windowMs } = settings.antispam;
            return post(
                config,
                `**Antispam block**\n<@${userId}> created ${channels} short-lived channels in ${windowMs / 60_000} minutes.\nBlocked until <t:${unix(until)}:f>.`,
                YELLOW,
            );
        },

        async log(config, text) {
            if (flagOn(config, "LOG_CHANNELS")) await post(config, text, settings.accentColor);
        },
    };
}
