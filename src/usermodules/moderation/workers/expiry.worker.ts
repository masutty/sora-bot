import type { BotClient } from "@/core/bot-client";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import type { DueBatch } from "../repository/cases.repository";
import { settings } from "../settings";
import type { CaseRow } from "../types";

/** What a tick needs, injected so tests use neither the database nor Discord. */
export interface ExpiryDeps {
    now(): Date;
    dueCases(batch: DueBatch): Promise<CaseRow[]>;
    expire(row: CaseRow): Promise<unknown>;
}

/** Ends the due cases, a fair share per server; one failing case is logged, waits, and never stops the others. */
export function createExpiryTick(deps: ExpiryDeps): () => Promise<void> {
    const { perGuild, total } = settings.expiry;
    const runner = createFairRunner({ ...settings.expiry, now: () => deps.now().getTime() });
    return async () => {
        await runner.run(
            await deps.dueCases({ now: deps.now(), perGuild, total, skip: runner.skip() }),
            (row) => ({ guildId: row.guild_id, key: row.id }),
            (row) => deps.expire(row),
        );
    };
}

/** The cog wires the real deps; the tick is built once on the first run. */
export function expiryWorker(getDeps: (client: BotClient) => ExpiryDeps) {
    let tick: (() => Promise<void>) | null = null;
    return defineWorker({
        name: "expiry",
        intervalMs: 60_000,
        runOnStart: true,
        run: async (client) => {
            tick ??= createExpiryTick(getDeps(client));
            await tick();
        },
    });
}
