import { type ButtonInteraction, MessageFlags } from "discord.js";
import { defineComponent } from "@/define";
import { Logger } from "@/utils/logging";
import { defaultWebhookDeps, type MemberWebhook, regenerateWebhook, type WebhookDeps } from "../services/webhook.service";
import { BiomeHuntError } from "../types";
import { confirmRegenerationPayload, WEBHOOK_PREFIX, webhookDm, webhookErrorPayload, webhookPayload } from "../views/webhook.view";

const logger = new Logger("biomehunt.components.webhook");

/** Puts the new webhook in the DM the member clicked on: it is the message they keep, and it still shows the old one. */
async function updateDm(interaction: ButtonInteraction, dmId: string, webhook: MemberWebhook): Promise<void> {
    const message = await (await interaction.user.createDM()).messages.fetch(dmId);
    const guild = interaction.client.guilds.cache.get(webhook.guildId);
    const { userId, channelId, url } = webhook;
    // A message can't go back from components to an embed, so each kind stays what it is.
    if (message.embeds.length > 0 && guild && url) await message.edit(webhookDm("regenerated", guild, { userId, channelId, url }));
    else await message.edit(webhookPayload(webhook));
}

const OLD_STILL_THERE = "I couldn't delete your old webhook. Ask the staff to remove it";

/**
 * `biomehunt:webhook:<userId>:<ask|confirm>[:<dmId>]` - Regenerate on a webhook message. Persistent, so it
 * keeps working on an old DM; the service refuses anyone but the channel's owner.
 */
export function webhookComponent(deps?: WebhookDeps) {
    return defineComponent({
        prefix: WEBHOOK_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton()) return;
            const userId = Number(parts[0]);
            if (!Number.isInteger(userId)) return;

            if (parts[1] !== "confirm") {
                const ask = confirmRegenerationPayload(userId, interaction.inGuild() ? undefined : interaction.message.id);
                await interaction.reply({ ...ask, flags: ask.flags | MessageFlags.Ephemeral });
                return;
            }

            // Creating and deleting webhooks can outlast Discord's 3 s window.
            await interaction.deferUpdate();
            try {
                const webhook = await regenerateWebhook(userId, interaction.user.id, deps ?? defaultWebhookDeps(client));
                await interaction.editReply(webhookPayload(webhook, webhook.oldRemoved ? [] : [OLD_STILL_THERE]));
                if (parts[2]) {
                    await updateDm(interaction, parts[2], webhook).catch((err) =>
                        logger.warn("Could not put the new webhook in the DM", { error: String(err) }),
                    );
                }
            } catch (err) {
                const expected = err instanceof BiomeHuntError;
                await interaction.editReply(webhookErrorPayload(expected ? err.message : "Something went wrong. Please try again."));
                if (!expected) throw err;
            }
        },
    });
}
