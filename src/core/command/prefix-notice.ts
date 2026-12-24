/**
 * Tells a new server, once, that the prefix can change: `!` is the prefix of many bots. Servers from
 * before this existed are marked as told by the backfill in `database/migrate.ts`.
 */
import { config } from "@/config";
import { claimPrefixNotice } from "@/database/guild-modules.repository";
import { EmbedFormatter, type FormattedReply } from "@/utils/format";
import { Logger } from "@/utils/logging";

const logger = new Logger("core.prefix-notice");

/** Servers that need no more checks, so the database is asked once per server and process. */
const settled = new Set<string>();

export interface PrefixNoticeDeps {
    claim(guildId: string): Promise<boolean>;
    settled: Set<string>;
}

export async function sendPrefixNotice(
    call: { guildId: string; prefix: string; command: string; send(payload: FormattedReply): Promise<unknown> },
    deps: PrefixNoticeDeps = { claim: claimPrefixNotice, settled },
): Promise<void> {
    if (call.prefix !== config.bot.defaultPrefix || call.command === "setprefix" || deps.settled.has(call.guildId)) return;
    deps.settled.add(call.guildId);
    try {
        if (!(await deps.claim(call.guildId))) return;
        await call.send(
            EmbedFormatter.info(
                `My prefix here is \`${call.prefix}\`. If it clashes with another bot, an admin can change it with \`/setprefix\`.`,
                { emoji: false },
            ),
        );
    } catch (err) {
        logger.warn(`Prefix notice failed in guild ${call.guildId}`, { error: err instanceof Error ? err.message : String(err) });
    }
}
