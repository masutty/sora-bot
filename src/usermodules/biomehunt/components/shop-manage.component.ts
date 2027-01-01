import { MessageFlags } from "discord.js";
import { defineComponent, type RunViewOptions, runView } from "@/define";
import { normalizePurchaseCode } from "../constants/shop.constants";
import type { ShopDeps } from "../services/shop.service";
import { clickerLevel, forStaff } from "../services/staff.service";
import { purchaseCardView, SHOP_MANAGE_PREFIX } from "../views/shop-purchase.view";

/**
 * `biomehunt:shop-manage:<code>` - the Manage button on a sale post. Administrators only; opens the
 * purchase card privately for the clicker. `viewTransport` is a test seam.
 */
export function shopManageComponent(deps?: ShopDeps, viewTransport?: RunViewOptions["transportFactory"]) {
    return defineComponent({
        prefix: SHOP_MANAGE_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton() || !interaction.guild) return;
            if (clickerLevel(interaction) !== "admin") {
                await interaction.reply({ content: "Only admins can manage purchases.", flags: MessageFlags.Ephemeral });
                return;
            }
            // Acknowledged first: the lookup below must not eat Discord's 3s window.
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const shopDeps = deps ?? (await import("../services/shop-deps.service")).defaultShopDeps(client);
            const code = normalizePurchaseCode(parts[0] ?? "");
            const purchase = code ? await shopDeps.getPurchaseByCode(interaction.guild.id, code) : null;
            if (!code || !purchase) {
                await interaction.editReply({ content: "This purchase no longer exists." });
                return;
            }
            await runView(
                forStaff(interaction.guild, "admin", purchaseCardView(shopDeps)),
                { guildId: interaction.guild.id, code, fromMenu: false },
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
