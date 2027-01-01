import { ContainerBuilder, type Guild, MessageFlags, SeparatorSpacingSize } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineView, type ViewDefinition } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { getMacroChannelByUserId, getUserByDiscordId } from "../repository/users.repository";
import { addDangerRows } from "./member-admin.screens";
import { type DangerDeps, dangerHandlers, defaultDangerDeps } from "./member-danger.screens";

export interface LeftMemberSnapshot {
    /** False once everything was deleted. */
    profile: boolean;
    /** `null` when nobody saw them leave. */
    leftAt: Date | null;
    channelId: string | null;
}

export interface LeftMemberDeps extends DangerDeps {
    load(): Promise<LeftMemberSnapshot>;
}

export function defaultLeftMemberDeps(client: BotClient, guild: Guild, discordUserId: string, adminId: string): LeftMemberDeps {
    return {
        ...defaultDangerDeps(client, guild.id, discordUserId, adminId),
        load: async () => {
            const user = await getUserByDiscordId(guild.id, discordUserId);
            const row = user ? await getMacroChannelByUserId(user.id) : null;
            return {
                profile: user !== null,
                leftAt: user?.left_at?.getTime() ? user.left_at : null,
                channelId: row?.channel_id ?? null,
            };
        },
    };
}

/** `/admin member` for someone who left: only what can still be done with their data. `limited` = a moderator. */
export function leftMemberView(
    name: string,
    deps: LeftMemberDeps,
    opts: { limited?: boolean } = {},
): ViewDefinition<LeftMemberSnapshot, void, undefined> {
    return defineView<LeftMemberSnapshot, void, undefined>({
        name: "biomehunt.member-left",
        initial: () => deps.load(),
        render: (s, kit) => {
            const lines = [
                `## \`${name}\``,
                s.leftAt ? `Left the server <t:${Math.floor(s.leftAt.getTime() / 1000)}:R>` : "Left the server",
            ];
            if (s.channelId) lines.push(`Macro channel: <#${s.channelId}>`);
            if (!s.profile) lines.push("-# No data left in this server.");

            const container = new ContainerBuilder().addTextDisplayComponents((td) => td.setContent(lines.join("\n")));
            const divider = () => {
                container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
            };
            if (s.profile && !opts.limited) {
                divider();
                addDangerRows(container, divider, kit, s.channelId !== null);
            }
            const close = kit.row(kit.button("close", (b) => b.setLabel("Close")));
            return { flags: MessageFlags.IsComponentsV2, components: [container, close], allowedMentions: NO_PINGS };
        },
        on: {
            close: (c) => c.done(),
            // A moderator doesn't get these handlers, so no change can run even if a button were ever drawn.
            ...(opts.limited
                ? {}
                : dangerHandlers<LeftMemberSnapshot>(name, deps, async (c) => {
                      Object.assign(c.state, await deps.load());
                  })),
        },
    });
}
