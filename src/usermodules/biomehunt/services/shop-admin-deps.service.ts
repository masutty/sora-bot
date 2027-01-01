import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { handOutProblem } from "@/define";
import { countPending, countPendingForItem, listPurchases } from "../repository/purchases.repository";
import {
    ensureShop,
    insertItem,
    listLiveItems,
    moveItem,
    removeItem,
    setSalesChannel,
    setShopOpen,
    updateItem,
} from "../repository/shop.repository";
import { roleDangerIn } from "../views/role-check";
import type { ShopAdminDeps } from "../views/shop-admin.view";
import { recordRolePick } from "./role-approval.service";
import { defaultShopDeps } from "./shop-deps.service";

/**
 * The real wiring of `/admin shop`. Lives apart from the view so a test that imports the view
 * never loads the real repositories.
 */
export function defaultShopAdminDeps(client: BotClient, guild: Guild): ShopAdminDeps {
    const shop = defaultShopDeps(client);
    return {
        guildId: guild.id,
        shop,
        ensureShop,
        listLiveItems,
        insertItem,
        updateItem,
        removeItem,
        moveItem,
        setShopOpen,
        setSalesChannel,
        listPurchases,
        countPending,
        countPendingForItem,
        economyOn: (guildId) => shop.economyOn(guildId),
        checkRole: (guildId, roleId) => shop.checkRole(guildId, roleId),
        roleDanger: (roleId) => roleDangerIn(guild, roleId),
        handOutProblem: (userId, roleId) => handOutProblem(guild, userId, roleId),
        recordRolePick: (userId, roleId, picked) => recordRolePick(guild, userId, roleId, "shop", picked),
    };
}
