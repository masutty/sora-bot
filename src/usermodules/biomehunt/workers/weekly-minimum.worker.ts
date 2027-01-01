import type { BotClient } from "@/core/bot-client";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import { defaultWeeklySweepDeps, runWeeklyMinimums } from "../services/weekly-minimum.service";
import { settings } from "../settings";

const runner = createFairRunner(settings.queues.weeklyMinimum);

/** Reminds members below the weekly minimum, and posts the report when the week closes. */
export const weeklyMinimumWorker = defineWorker({
    name: "weekly-minimum",
    intervalMs: settings.workers.weeklyMinimumTickMs,
    run: (client: BotClient) => runWeeklyMinimums(defaultWeeklySweepDeps(client), undefined, runner),
});
