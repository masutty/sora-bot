import { ContainerBuilder, MessageFlags, OAuth2Scopes, PermissionFlagsBits, SeparatorSpacingSize, SlashCommandBuilder } from "discord.js";
import { config } from "@/config";
import type { BotClient } from "@/core/bot-client";
import { hotReloadBot, unloadCog } from "@/core/cog-loader";
import type { CommandContext } from "@/core/command/command-context";
import { slashSync } from "@/core/command/slash-sync";
import { listWorkerStats } from "@/core/worker/worker";
import { getPoolStats, query } from "@/database/connection";
import { defineCommand, ownerGuard } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter } from "@/utils/format";
import { getLogLevels, LOG_LEVELS, LOG_RETENTION_DAYS, Logger, type LogLevel, setLogLevel } from "@/utils/logging";
import { getEventLoopLag, getEventLoopLagDetail } from "@/utils/metrics";
import { diskTraceSources, findTraceLines, normalizeTraceId } from "@/utils/trace-lookup";
import { getBuildInfo, versionLabel } from "@/utils/version";
import { classifyLiveArgs, type Destination, parseFilter } from "../live-feed/filter";
import { type FeedSurface, liveFeed } from "../live-feed/live-feed";
import type { FeedPayload } from "../live-feed/render";
import { traceView } from "../views/trace.view";
import { buildWorkersContainer } from "../views/workers.view";
import { addUserSubcommands, runUserSubcommand, USER_SUBCOMMANDS } from "./bot-user";

const logger = new Logger("admin.commands.bot");

const P = PermissionFlagsBits;

/**
 * What `bot invite` asks for: only what the cogs use, never Administrator, so a bug or a leaked token
 * can't do more than this. A cog that needs a new permission adds it here.
 */
export const INVITE_PERMISSIONS = [
    // Posting: menus, forwards, logs, transcripts.
    P.ViewChannel,
    P.SendMessages,
    P.EmbedLinks,
    P.AttachFiles,
    P.ReadMessageHistory,
    P.AddReactions,
    P.UseExternalEmojis,
    // Pinging roles that are not mentionable (forwards, badge posts, tickets); allowedMentions still limits who.
    P.MentionEveryone,
    // Sticky reposts, clear, auto-delete.
    P.ManageMessages,
    // Macro and ticket channels, their names and overwrites.
    P.ManageChannels,
    // Status, quota, shop, badge and temporary roles.
    P.ManageRoles,
    // Macro channel webhooks.
    P.ManageWebhooks,
    // Moderation.
    P.ModerateMembers,
    P.KickMembers,
    P.BanMembers,
    // A ticket channel can only grant its author what the bot has itself.
    P.UseExternalStickers,
    P.SendVoiceMessages,
    P.UseApplicationCommands,
];

// Pure-read subcommands (as opposed to reload/log-set/sync/shutdown, which change state) -
// these get a neutral embed instead of a green success checkmark, since nothing was "done".
const READONLY_SUBCOMMANDS = new Set(["commands", "servers", "ping", "memory", "db", "event-loop", "uptime", "invite", "trace", "version"]);

export default defineCommand({
    name: "bot",
    description: "Bot administration.",
    category: CommandCategory.ADMIN,

    botOwnerOnly: true,
    showOnHelp: false,

    options: addUserSubcommands(
        new SlashCommandBuilder()
            .addSubcommandGroup((g) =>
                g
                    .setName("mod")
                    .setDescription("Cog management.")
                    .addSubcommand((s) =>
                        s
                            .setName("unload")
                            .setDescription("Unload a cog.")
                            .addStringOption((o) => o.setName("name").setDescription("Cog name").setRequired(true)),
                    ),
            )
            .addSubcommandGroup((g) =>
                g
                    .setName("log")
                    .setDescription("Runtime log level control.")
                    .addSubcommand((s) =>
                        s
                            .setName("set")
                            .setDescription("Change the console's or the log file's minimum level - no restart needed.")
                            .addStringOption((o) =>
                                o
                                    .setName("level")
                                    .setDescription("Minimum level to show/capture")
                                    .setRequired(true)
                                    .addChoices(...LOG_LEVELS.map((l) => ({ name: l, value: l }))),
                            )
                            .addStringOption((o) =>
                                o
                                    .setName("target")
                                    .setDescription("Where to apply it (default: console)")
                                    .addChoices(
                                        { name: "Console", value: "console" },
                                        { name: "File (logs/combined-*.log)", value: "file" },
                                    ),
                            ),
                    )
                    .addSubcommand((s) => s.setName("show").setDescription("Show the current console/file log levels."))
                    .addSubcommand((s) =>
                        s
                            .setName("live")
                            .setDescription("Stream the bot's logs into a self-updating message for a short while.")
                            .addStringOption((o) =>
                                o
                                    .setName("destination")
                                    .setDescription("Where to post the feed (default: ephemeral for slash, DM for prefix)")
                                    .addChoices(
                                        { name: "Ephemeral", value: "ephemeral" },
                                        { name: "DM", value: "dm" },
                                        { name: "Channel", value: "channel" },
                                    ),
                            )
                            .addStringOption((o) => o.setName("filter").setDescription("Namespaces, comma-separated; -x excludes"))
                            .addStringOption((o) =>
                                o
                                    .setName("level")
                                    .setDescription("Minimum level to show (default: info)")
                                    .addChoices(...LOG_LEVELS.map((l) => ({ name: l, value: l }))),
                            ),
                    ),
            )
            .addSubcommand((sub) =>
                sub.setName("reload").setDescription("Hot reloads the entire bot - picks up code changes in any file, no restart needed."),
            )
            .addSubcommand((sub) => sub.setName("sync").setDescription("Sync slash commands with Discord."))
            .addSubcommand((sub) => sub.setName("feedback").setDescription("Feedback members sent, and where it goes."))
            .addSubcommand((sub) => sub.setName("status").setDescription("Show bot status."))
            .addSubcommand((sub) => sub.setName("workers").setDescription("Lists the background workers and how their last run went."))
            .addSubcommand((sub) =>
                sub
                    .setName("trace")
                    .setDescription("Shows every log line of one Error ID.")
                    .addStringOption((o) => o.setName("id").setDescription("Error ID").setRequired(true)),
            )
            .addSubcommand((sub) => sub.setName("shutdown").setDescription("Shut down the bot gracefully."))
            .addSubcommand((sub) => sub.setName("version").setDescription("Shows the running version."))
            .addSubcommand((sub) => sub.setName("uptime").setDescription("Shows how long the process has been running."))
            .addSubcommand((sub) => sub.setName("invite").setDescription("Generates the bot's invite link."))
            .addSubcommand((sub) => sub.setName("commands").setDescription("Lists registered commands, grouped by cog."))
            .addSubcommand((sub) => sub.setName("servers").setDescription("Lists the servers the bot is in."))
            .addSubcommand((sub) => sub.setName("ping").setDescription("WebSocket and database latency."))
            .addSubcommand((sub) => sub.setName("memory").setDescription("Detailed process memory and CPU usage."))
            .addSubcommand((sub) => sub.setName("db").setDescription("Connection pool detail."))
            .addSubcommand((sub) => sub.setName("event-loop").setDescription("Event-loop lag detail (percentiles).")),
    ),

    // Read-only diagnostics expose internals (pool target, memory, server list...) - never posted
    // publicly in a channel via prefix, only as an ephemeral slash reply.
    subcommandModes: {
        feedback: "slash",
        db: "slash",
        "event-loop": "slash",
        uptime: "slash",
        invite: "slash",
        commands: "slash",
        servers: "slash",
        ping: "slash",
        memory: "slash",
    },

    async run(ctx) {
        const group = ctx.args.getSubcommandGroup();
        const sub = ctx.args.getSubcommand(); // never null: the framework answers a bare `!bot` with its usage
        const routeKey = group ? `${group}-${sub}` : `${sub}`;

        if (ctx.mode === "prefix") logger.info(`Executing ${routeKey} command...`);

        // Bot-wide user moderation (ban/unban/info/note/notes/unnote) - own replies, outside the string pipeline below.
        if (!group && sub && USER_SUBCOMMANDS.has(sub)) {
            await runUserSubcommand(ctx, sub);
            return;
        }

        // ComponentsV2 can't coexist with embed/content in the same message - own reply, outside
        // the generic string -> EmbedFormatter pipeline used by the rest of the subcommands.
        if (routeKey === "status") {
            await ctx.reply({ flags: MessageFlags.IsComponentsV2, components: [buildStatusContainer(ctx.client)] }, { ephemeral: true });
            return;
        }

        if (routeKey === "workers") {
            const container = buildWorkersContainer(listWorkerStats(), ctx.mode === "slash");
            await ctx.reply({ flags: MessageFlags.IsComponentsV2, components: [container] }, { ephemeral: true });
            return;
        }

        if (routeKey === "trace") {
            await runTrace(ctx);
            return;
        }

        if (routeKey === "feedback") {
            if (!ctx.client.cogs.has("feedback")) {
                await ctx.reply(EmbedFormatter.error("The feedback module is not loaded. Check `DISABLED_COG_DIRS`."), {
                    ephemeral: true,
                });
                return;
            }
            await ctx.defer({ ephemeral: true });
            const { manageView } = await import("@/modules/feedback/views/manage.view");
            await ctx.open({ ...manageView(ctx.client), allowed: ownerGuard }, {}, { ephemeral: true });
            return;
        }

        if (routeKey === "log-live") {
            await runLogLive(ctx);
            return;
        }

        await ctx.defer({ ephemeral: true });

        // Owner-only: the raw error message is shown on purpose (it's the operator reading it).
        try {
            const result = await runSubcommand(
                routeKey,
                {
                    name: ctx.args.getString("name"),
                    level: ctx.args.getString("level"),
                    target: ctx.args.getString("target"),
                },
                ctx.client,
            );
            const formatted = READONLY_SUBCOMMANDS.has(routeKey) ? EmbedFormatter.plain(result) : EmbedFormatter.success(result);
            await ctx.reply(formatted);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logger.error(err instanceof Error ? err : new Error(msg));
            await ctx.reply(EmbedFormatter.error(msg));
        }
    },
});

// ─── Shared logic ─────────────────────────────────────────────────────────────

interface SubcommandArgs {
    name: string | null;
    level: string | null;
    target: string | null;
}

async function runSubcommand(sub: string, { name, level, target }: SubcommandArgs, client: BotClient): Promise<string> {
    switch (sub) {
        case "mod-unload":
            if (!name) throw new Error("Cog name required.");
            await unloadCog(client, name);
            return `Cog \`${name}\` unloaded.`;

        case "log-set": {
            if (!level || !(LOG_LEVELS as readonly string[]).includes(level)) {
                throw new Error(`Level must be one of: ${LOG_LEVELS.join(", ")}`);
            }
            const resolvedTarget = target === "file" ? "file" : "console";
            setLogLevel(resolvedTarget, level as LogLevel);
            return `Log level for **${resolvedTarget}** set to \`${level}\` (runtime only - reverts on restart).`;
        }

        case "log-show": {
            const levels = getLogLevels();
            return `**Console:** \`${levels.console}\`\n**File (logs/combined-*.log):** \`${levels.file}\``;
        }

        case "reload": {
            await liveFeed.endActive("bot reload");
            const failures = await hotReloadBot(client);
            const summary = `Bot reloaded: ${client.cogs.size} cog(s), ${client.commands.size} command(s).`;
            // hotReloadBot doesn't abort the whole reload if ONE cog fails (same resilience as
            // boot) - but here, unlike boot, someone's waiting on a response: reporting success
            // when a cog got left behind would be a lie. Turns into an error even though the rest
            // reloaded fine.
            if (failures.length) {
                throw new Error(`${summary}\n⚠️ Failed to load: ${failures.map((f) => `\`${f.cog}\` (${f.error})`).join(", ")}`);
            }
            return summary;
        }

        case "sync": {
            const failed = await slashSync(client).syncAll({ force: true });
            if (failed.length)
                throw new Error(`Synced, except in ${failed.length} server(s): ${failed.map((id) => `\`${id}\``).join(", ")}`);
            return `Slash command tree synced (${client.commands.size} commands).`;
        }

        case "shutdown":
            await liveFeed.endActive("bot shutdown");
            setTimeout(() => process.emit("SIGTERM"), 500);
            return "Shutting down... 👋";

        case "version":
            return `\`${versionLabel(getBuildInfo())}\``;

        case "uptime":
            return `Uptime: ${formatUptime(process.uptime())}`;

        case "invite":
            return client.generateInvite({
                scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands],
                permissions: INVITE_PERMISSIONS,
            });

        case "commands": {
            const lines = [...client.cogs.values()].map(
                (c) => `**${c.name}** (${c.commands?.length ?? 0}): ${c.commands?.map((cmd) => `\`${cmd.name}\``).join(", ") || "-"}`,
            );
            return [`**Total:** ${client.commands.size} command(s)`, "", ...lines].join("\n");
        }

        case "servers": {
            const guilds = [...client.guilds.cache.values()];
            const shown = guilds.slice(0, 20).map((g) => `- **${g.name}** (\`${g.id}\`) - ${g.memberCount} member(s)`);
            const extra = guilds.length > 20 ? `\n... and ${guilds.length - 20} more` : "";
            return `${[`**Total:** ${guilds.length} server(s)`, "", ...shown].join("\n")}${extra}`;
        }

        case "ping": {
            const dbStart = Date.now();
            await query("SELECT 1");
            const dbMs = Date.now() - dbStart;
            return `**WebSocket:** ${client.ws.ping}ms\n**Database:** ${dbMs}ms (\`SELECT 1\`)`;
        }

        case "memory": {
            const mem = process.memoryUsage();
            const cpu = process.resourceUsage();
            return [
                `**RSS:** ${formatMb(mem.rss)}`,
                `**Heap:** ${formatMb(mem.heapUsed)} / ${formatMb(mem.heapTotal)}`,
                `**External:** ${formatMb(mem.external)}`,
                `**Array buffers:** ${formatMb(mem.arrayBuffers)}`,
                `**CPU (user/system):** ${Math.round(cpu.userCPUTime / 1000)}ms / ${Math.round(cpu.systemCPUTime / 1000)}ms`,
            ].join("\n");
        }

        case "db": {
            const pool = getPoolStats();
            return [
                `**Connections:** ${pool.total} total, ${pool.idle} idle, ${pool.waiting} waiting`,
                `**Config:** max ${config.database.poolMax}, idle timeout ${config.database.poolIdleTimeout}ms`,
                `**Target:** \`${config.database.user}@${config.database.host}:${config.database.port}/${config.database.database}\`${config.database.ssl ? " (SSL)" : ""}`,
            ].join("\n");
        }

        case "event-loop": {
            const d = getEventLoopLagDetail();
            return [
                `**Mean:** ${d.meanMs}ms`,
                `**Min / Max:** ${d.minMs}ms / ${d.maxMs}ms`,
                `**p50 / p95 / p99:** ${d.p50Ms}ms / ${d.p95Ms}ms / ${d.p99Ms}ms`,
                `**Std dev:** ${d.stddevMs}ms`,
            ].join("\n");
        }

        default:
            throw new Error(`Unknown subcommand: ${sub}`);
    }
}

// ─── Trace ──────────────────────────────────────────────────────────────────────

async function runTrace(ctx: CommandContext): Promise<void> {
    // Scanning the log files can outlast Discord's 3 s window.
    await ctx.defer({ ephemeral: true });
    const id = normalizeTraceId(ctx.args.getString("id") ?? "");
    const days = Number(LOG_RETENTION_DAYS) || 14;
    const lines = await findTraceLines(id, diskTraceSources(days));
    if (lines.length === 0) {
        await ctx.reply(EmbedFormatter.plain(`No log lines for Error ID \`${id}\` in the last ${days} days of logs.`));
        return;
    }
    await ctx.open({ ...traceView(), allowed: ownerGuard }, { id, lines }, { ephemeral: true });
}

// ─── Live log feed ──────────────────────────────────────────────────────────────

// Outside the string pipeline: the feed is ComponentsV2 and lives in a message the controller keeps editing.
async function runLogLive(ctx: CommandContext): Promise<void> {
    const args = classifyLiveArgs([ctx.args.getString("destination"), ctx.args.getString("filter"), ctx.args.getString("level")]);
    const destination: Destination = args.destination ?? (ctx.mode === "slash" ? "ephemeral" : "dm");

    if (destination === "ephemeral" && ctx.mode === "prefix") {
        await ctx.reply(EmbedFormatter.error("Ephemeral only works with the slash command."));
        return;
    }

    // Closing a previous feed or opening a DM can outlast Discord's 3 s window, so claim the interaction first.
    // Every reply below (ephemeral feed, ack, error) then fills this deferred response.
    if (ctx.mode === "slash") await ctx.defer({ ephemeral: true });

    try {
        await liveFeed.start({
            surface: buildFeedSurface(ctx, destination),
            destination,
            filter: parseFilter(args.filter),
            level: args.level ?? "info",
            // The 14 min ceiling counts from the invocation, not from when the feed message is finally sent.
            startedAt: ctx.createdTimestamp,
        });
    } catch (err) {
        logger.error(err instanceof Error ? err : new Error(String(err)));
        const msg =
            err instanceof DmSendError
                ? "Couldn't DM you - are your DMs open?"
                : `Couldn't start the live feed: ${err instanceof Error ? err.message : String(err)}`;
        await ctx.reply(EmbedFormatter.error(msg), { ephemeral: true });
        return;
    }

    // The feed message is separate from the slash response; acknowledge so the interaction doesn't hang.
    if (ctx.mode === "slash" && destination !== "ephemeral") {
        await ctx.reply(EmbedFormatter.success(destination === "dm" ? "Live feed sent to your DMs." : "Live feed started."), {
            ephemeral: true,
        });
    }
}

/** The DM itself failed to send (as opposed to any other start failure). */
class DmSendError extends Error {}

type EditableMessage = { edit(payload: FeedPayload): Promise<unknown> };

function buildFeedSurface(ctx: CommandContext, destination: Destination): FeedSurface {
    if (destination === "ephemeral") {
        return {
            send: async (payload) => void (await ctx.reply(payload, { ephemeral: true })),
            edit: async (payload) => void (await ctx.editReply(payload)),
        };
    }

    // DM and channel: a separate message, kept as the handle `edit` works on.
    let message: EditableMessage | null = null;
    return {
        async send(payload) {
            if (destination === "dm") {
                try {
                    message = await ctx.user.send(payload);
                } catch (err) {
                    throw new DmSendError(err instanceof Error ? err.message : String(err), { cause: err });
                }
                return;
            }
            const channel = (ctx.raw.kind === "slash" ? ctx.raw.interaction.channel : ctx.raw.message.channel) as {
                send?: (payload: FeedPayload) => Promise<EditableMessage>;
            } | null;
            if (!channel?.send) throw new Error("Can't post the live feed in this channel.");
            message = await channel.send(payload);
        },
        async edit(payload) {
            await message?.edit(payload);
        },
    };
}

// ─── Status (ComponentsV2) ──────────────────────────────────────────────────────

function addSection(container: ContainerBuilder, content: string): void {
    container.addTextDisplayComponents((td) => td.setContent(content));
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
}

const unix = (date: Date) => Math.floor(date.getTime() / 1000);

/** `v1.0.0-052-38069fd <t:R>` + the commit subject as subtext - "commit unknown" when the build had none. */
function versionLines(): string[] {
    const build = getBuildInfo();
    if (!build.commit) return [`**Version:** ${versionLabel(build)}, commit unknown`];
    const when = build.committedAt ? ` <t:${unix(build.committedAt)}:R>` : "";
    return [`**Version:** \`${versionLabel(build)}\`${when}`, ...(build.subject ? [`-# ${build.subject}`] : [])];
}

function buildStatusContainer(client: BotClient): ContainerBuilder {
    const mem = process.memoryUsage();
    const pool = getPoolStats();
    const eventLoop = getEventLoopLag();
    const workers = listWorkerStats();
    const failing = workers.filter((w) => w.lastError).length;

    const container = new ContainerBuilder().setAccentColor(0x5865f2);

    container.addTextDisplayComponents((td) => td.setContent("## 🤖 Bot Status"));
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    addSection(
        container,
        [...versionLines(), `**Started:** <t:${unix(getBuildInfo().startedAt)}:f> (${formatUptime(process.uptime())} ago)`].join("\n"),
    );

    addSection(
        container,
        [`**Cogs:** ${client.cogs.size}`, `**Commands:** ${client.commands.size}`, `**Servers:** ${client.guilds.cache.size}`].join("\n"),
    );

    addSection(
        container,
        [
            `**Ping:** ${client.ws.ping}ms`,
            `**Memory:** ${formatMb(mem.rss)} RSS, ${formatMb(mem.heapUsed)}/${formatMb(mem.heapTotal)} heap`,
        ].join("\n"),
    );

    container.addTextDisplayComponents((td) =>
        td.setContent(
            [
                `-# DB pool: ${pool.total} total, ${pool.idle} idle, ${pool.waiting} waiting${pool.waiting > 0 ? " ⚠️" : ""}`,
                `-# Event loop lag: ${eventLoop.meanMs}ms mean, ${eventLoop.maxMs}ms max${eventLoop.maxMs > 100 ? " ⚠️" : ""}`,
                `-# Workers: ${workers.length}${failing > 0 ? `, ${failing} failing ⚠️` : ""}`,
            ].join("\n"),
        ),
    );

    return container;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatMb(bytes: number): string {
    return `${Math.round(bytes / 1024 / 1024)}MB`;
}

function formatUptime(seconds: number): string {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`].filter(Boolean).join(" ");
}
