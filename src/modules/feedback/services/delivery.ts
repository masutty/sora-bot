/** Where feedback goes, and whether it is on. In memory, so a click never waits for the database. */
import { config } from "@/config";
import { setBotWideSwitch } from "@/core/modules/module-state";
import { type Delivery, loadDelivery, saveDelivery } from "../repository/delivery.repository";

export type Target = { kind: "channel"; channelId: string } | { kind: "dm"; userId: string };

const DEFAULTS: Delivery = { enabled: true, dm_owner: true, channel_id: null };
let current = DEFAULTS;

/** The channel, else the first bot owner, else nowhere: it stays saved until there is a place for it. */
export function targetOf({ channel_id, dm_owner }: Delivery, ownerId: string | undefined): Target | null {
    if (channel_id) return { kind: "channel", channelId: channel_id };
    return dm_owner && ownerId ? { kind: "dm", userId: ownerId } : null;
}

export const getDelivery = (): Delivery => current;
export const currentTarget = () => targetOf(current, config.bot.ownerIds[0]);

export async function startDelivery(): Promise<void> {
    current = (await loadDelivery()) ?? DEFAULTS;
    setBotWideSwitch("feedback", current.enabled);
}

export async function changeDelivery(change: Partial<Delivery>): Promise<void> {
    const next = { ...current, ...change };
    await saveDelivery(next);
    current = next;
    setBotWideSwitch("feedback", next.enabled);
}
