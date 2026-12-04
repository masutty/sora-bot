import { MessageFlags } from "discord.js";
import { defineComponent, type RunViewOptions, runView } from "@/define";
import * as grantsRepo from "../repository/grants.repository";
import { createVanityDiscord } from "../services/discord-deps";
import { type VanityService, vanityService } from "../services/vanity.service";
import { chooserView } from "../views/chooser.view";

export const CHOOSE_PREFIX = "vanity:choose";
/** The Choose roles button of a posted panel. */
export const CHOOSE_ID = `${CHOOSE_PREFIX}:open`;

export interface ChooseDeps {
    service: Pick<VanityService, "choices" | "apply">;
    roleName(guildId: string, roleId: string): string;
}

/**
 * `vanity:choose:open` - the button on a posted panel. Opens, only for the clicker, a select of the
 * vanity roles granted to them. `viewTransport` is a test seam.
 */
export function chooseComponent(deps?: ChooseDeps, viewTransport?: RunViewOptions["transportFactory"]) {
    return defineComponent({
        prefix: CHOOSE_PREFIX,
        handle: async (interaction, _parts, client) => {
            if (!interaction.isButton() || !interaction.guildId) return;
            // Acknowledged first: the lookups below must not eat Discord's 3s window.
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const d: ChooseDeps = deps ?? {
                service: vanityService(grantsRepo, createVanityDiscord(client)),
                roleName: (guildId, roleId) => client.guilds.cache.get(guildId)?.roles.cache.get(roleId)?.name ?? roleId,
            };
            const guildId = interaction.guildId;
            const choices = await d.service.choices(guildId, interaction.user.id);
            if (choices.roles.length === 0 && choices.unreachable.length === 0) {
                await interaction.editReply({ content: "You don't have any vanity roles." });
                return;
            }
            await runView(
                chooserView({ roleName: (id) => d.roleName(guildId, id), apply: d.service.apply }),
                { guildId, userId: interaction.user.id, ...choices },
                {
                    respond: (payload) => interaction.editReply(payload as never),
                    invoker: interaction.user,
                    editMessage: (message, payload) => interaction.webhook.editMessage(message, payload as never),
                    transportFactory: viewTransport,
                },
            );
        },
    });
}
