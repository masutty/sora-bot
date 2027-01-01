import type { GuildMember, PartialGuildMember } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import type { Kind, MessageConfig, Person } from "../types";
import { buildMessage } from "../views/message.view";

const logger = new Logger("welcome");

export interface WelcomeEventDeps {
    load(guildId: string, kind: Kind): Promise<MessageConfig>;
    clearChannel(guildId: string, channelId: string): Promise<void>;
    logError?(err: Error): void;
}

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** A member who left may be a partial: no nickname, and sometimes no user data. */
export async function personOf(member: GuildMember | PartialGuildMember): Promise<Person> {
    const user = member.user.partial ? await member.user.fetch().catch(() => member.user) : member.user;
    const username = user.username ?? user.id;
    return {
        id: member.id,
        username,
        displayName: member.nickname ?? user.globalName ?? username,
        avatarUrl: member.displayAvatarURL({ size: 256 }),
    };
}

export function createWelcomeEvents(deps: WelcomeEventDeps) {
    const logError = deps.logError ?? ((err: Error) => logger.error(err));
    /** Server and message -> the failure already logged, so a busy server doesn't repeat it on every join. */
    const logged = new Map<string, string>();

    async function announce(kind: Kind, member: GuildMember | PartialGuildMember): Promise<void> {
        const key = `${member.guild.id}:${kind}`;
        let channelId = "";
        try {
            const config = await deps.load(member.guild.id, kind);
            if (!config.enabled || !config.channelId) return;
            channelId = config.channelId;
            const channel = member.guild.channels.cache.get(channelId);
            if (!channel?.isSendable()) throw new Error("The channel is gone or can't take messages.");
            const person = await personOf(member);
            await channel.send({
                ...buildMessage(config, person, { name: member.guild.name, memberCount: member.guild.memberCount }),
                allowedMentions: kind === "welcome" ? { parse: [], users: [member.id] } : NO_PINGS,
            });
            logged.delete(key);
        } catch (err) {
            const error = asError(err);
            const failure = `${channelId}:${error.message}`;
            if (logged.get(key) === failure) return;
            logged.set(key, failure);
            logError(new Error(`The ${kind} message of server ${member.guild.id} failed: ${error.message}`, { cause: error }));
        }
    }

    return {
        async guildMemberAdd(_client: BotClient, member: GuildMember): Promise<void> {
            await announce("welcome", member);
        },

        /** Fires for leaves, kicks and bans alike. */
        async guildMemberRemove(_client: BotClient, member: GuildMember | PartialGuildMember): Promise<void> {
            await announce("goodbye", member);
        },

        async channelDelete(_client: BotClient, channel: object): Promise<void> {
            const { id, guildId } = channel as { id: string; guildId?: string };
            if (!guildId) return;
            await deps.clearChannel(guildId, id).catch((err) => logError(asError(err)));
        },
    };
}
