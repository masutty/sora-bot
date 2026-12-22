import { settings } from "../settings";

const { channels, windowMs, shortLivedMs } = settings.antispam;

/** Counts each member's short-lived channels in memory; a restart forgets them. */
export class ShortLivedTracker {
    private readonly seen = new Map<string, number[]>();

    /** Records a channel that emptied. True when it is the one that trips Antispam; the count then restarts. */
    record(guildId: string, userId: string, createdAt: number, emptiedAt: number): boolean {
        if (emptiedAt - createdAt > shortLivedMs) return false;
        const key = `${guildId}:${userId}`;
        const recent = (this.seen.get(key) ?? []).filter((at) => createdAt - at < windowMs);
        recent.push(createdAt);
        if (recent.length >= channels) {
            this.seen.delete(key);
            return true;
        }
        this.seen.set(key, recent);
        return false;
    }

    reset(guildId: string, userId: string): void {
        this.seen.delete(`${guildId}:${userId}`);
    }
}
