import type { Client } from "discord.js";
import { Logger } from "@/utils/logging";
import { claimDue, markSent, purgeReminders } from "../repository/reminders.repository";
import { settings } from "../settings";
import { reminderCard } from "../views/reminder.messages";
import { dmRefusal } from "./dm-check";

const logger = new Logger("time.delivery");
const PURGE_EVERY_MS = 60 * 60_000;

export interface DeliveryDeps {
    claimDue: typeof claimDue;
    markSent: typeof markSent;
    purge: typeof purgeReminders;
}

/** Sends what is due. What fails stays in the database, and its next try is already booked. */
export function createDelivery(deps: DeliveryDeps = { claimDue, markSent, purge: purgeReminders }) {
    let purgedAt = 0;
    return async (client: Client): Promise<void> => {
        // Cogs load before login.
        if (!client.isReady()) return;
        for (const reminder of await deps.claimDue(settings.deliveryBatch)) {
            try {
                await client.users.send(reminder.user_id, reminderCard(reminder, new Date()));
            } catch (err) {
                const why = dmRefusal(err);
                if (why) logger.warn(`reminder ${reminder.id} not delivered, try ${reminder.attempts}: DMs ${why}`);
                else logger.error(err instanceof Error ? err : new Error(String(err)), { reminder: reminder.id });
                continue;
            }
            await deps.markSent(reminder.id);
        }
        if (Date.now() - purgedAt > PURGE_EVERY_MS) {
            purgedAt = Date.now();
            await deps.purge();
        }
    };
}
