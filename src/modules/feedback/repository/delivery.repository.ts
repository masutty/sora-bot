import { query } from "@/database/connection";

/** The bot owner's choices in `/bot feedback`. */
export interface Delivery {
    enabled: boolean;
    /** Without a channel, cards go to the first bot owner's DMs. */
    dm_owner: boolean;
    channel_id: string | null;
}

export async function loadDelivery(): Promise<Delivery | null> {
    const { rows } = await query<Delivery & { [column: string]: unknown }>(`SELECT enabled, dm_owner, channel_id FROM fb_settings`);
    return rows[0] ?? null;
}

export async function saveDelivery({ enabled, dm_owner, channel_id }: Delivery): Promise<void> {
    await query(
        `INSERT INTO fb_settings (enabled, dm_owner, channel_id) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, dm_owner = EXCLUDED.dm_owner, channel_id = EXCLUDED.channel_id`,
        [enabled, dm_owner, channel_id],
    );
}
