import type { DMChannel, Guild, GuildMember, NonThreadGuildBasedChannel, PartialGuildMember, VoiceState } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { Logger } from "@/utils/logging";
import { memberInfo } from "./services/gateway";
import type { RoomService } from "./services/room.service";

const logger = new Logger("tempvc");

const logged = (work: Promise<void>): Promise<void> =>
    work.catch((err: unknown) => logger.error(err instanceof Error ? err : new Error(String(err))));

/** Gateway handlers of the tempvc cog, with the service injected. */
export function createTempVcEvents(deps: { service(client: BotClient): RoomService }) {
    return {
        async voiceStateUpdate(client: BotClient, before: VoiceState, now: VoiceState): Promise<void> {
            if (before.channelId === now.channelId) return; // mute, deafen, stream
            const member = now.member ?? before.member;
            if (!member) return;
            const info = memberInfo(member);
            const service = deps.service(client);
            if (before.channelId) await logged(service.left(info, before.channelId));
            if (now.channelId) await logged(service.joined(info, now.channelId));
        },

        async channelDelete(client: BotClient, channel: DMChannel | NonThreadGuildBasedChannel): Promise<void> {
            await logged(deps.service(client).channelDeleted(channel.id));
        },

        async guildAvailable(client: BotClient, guild: Guild): Promise<void> {
            await logged(deps.service(client).reconcile(guild.id));
        },

        /** The bot was added back to a server it had left. */
        async guildCreate(client: BotClient, guild: Guild): Promise<void> {
            await logged(deps.service(client).reconcile(guild.id));
        },

        /** discord.js drops the voice state with the member, so the voice event may not say which channel they left. */
        async guildMemberRemove(client: BotClient, member: GuildMember | PartialGuildMember): Promise<void> {
            await logged(deps.service(client).memberGone(member.guild.id));
        },
    };
}
