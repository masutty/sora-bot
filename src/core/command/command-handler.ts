import { type ChatInputCommandInteraction, Events, type Message, MessageFlags } from "discord.js";
import { config } from "@/config";
import { getGuildPrefix } from "@/database/guild.repository";
import type { CommandDefinition } from "@/types";
import { Logger } from "@/utils/logging";
import { getFailureQuip } from "@/utils/quips";
import { newTraceRef, runWithTrace, type TraceContext } from "@/utils/trace";
import type { BotClient } from "../bot-client";
import { MODULE_OFF } from "../component/component-router";
import { checkGuards } from "../guards";
import { commandCooldown, cooldownText, slowDownText, takeCommandSlot, takeCooldown } from "../limits/cooldown";
import { botBanReply } from "../moderation/bot-ban";
import { isCommandEnabled, isOffBotWide } from "../modules/module-state";
import {
    type CommandContext,
    type CommandMode,
    cachedMember,
    canAnswerIn,
    createPrefixContext,
    createSlashContext,
    type ReplyPayload,
} from "./command-context";
import { effectiveMode, hasSubcommands, isAllowed, selectHandler, subcommandKey } from "./command-dispatch";
import { buildUsagePayload } from "./command-usage";
import { describeFailure, failurePayload } from "./failure";
import { deriveSchema, deriveSubcommandSchema, PrefixArgs, replyUserArgs, typedUser } from "./prefix-args";
import { sendPrefixNotice } from "./prefix-notice";
import { errorReply } from "./user-facing-error";

const logger = new Logger("core.commandhandlers");
/** The command log: one line when an invocation starts, one when it ends (outcome + duration). */
const commandLogger = new Logger("core.commands");

// ─── Arg parser ───────────────────────────────────────────────────────────────

function parseArgs(input: string): string[] {
    const args: string[] = [];
    let current = "";
    let inQuotes = false;

    for (const char of input) {
        if (char === '"') {
            inQuotes = !inQuotes;
            continue;
        }
        // Any whitespace splits a token, not just a literal space - otherwise a command followed
        // by a newline (e.g. "!request\n```json\n...") glues everything up to the first real
        // space, which can land in the middle of the payload (JSON indentation) instead of right
        // after the command name. The command is never found, and it fails silently.
        if (/\s/.test(char) && !inQuotes) {
            if (current.length) {
                args.push(current);
                current = "";
            }
            continue;
        }
        current += char;
    }

    if (current.length) args.push(current);
    return args;
}

/** Fills the command's `prefixReplyUser` option with the replied message's author, unless a user was typed. */
async function withReplyUser(command: CommandDefinition, message: Message, raw: string[]): Promise<string[]> {
    const name = command.prefixReplyUser;
    if (!name || !message.reference?.messageId || typedUser(raw, name)) return raw;
    const replied = await message.fetchReference().catch(() => null);
    return replied ? replyUserArgs(raw, name, replied.author.id) : raw;
}

// ─── Shared dispatch ──────────────────────────────────────────────────────────

const GUILD_ONLY = "This command only works in a server.";

/** What someone who isn't a bot owner gets for a bot owner's command: the same as for a name that doesn't exist. */
const isUnknownTo = (def: CommandDefinition, userId: string) => def.botOwnerOnly === true && !config.bot.ownerIds.includes(userId);

/** Everything after "the command was found" - identical for both modes, driven by command-dispatch's pure rules. */
async function dispatch(
    def: CommandDefinition,
    ctx: CommandContext,
    invoke: {
        guardFailure: (guardError: string) => ReplyPayload;
        override: () => Promise<void>;
        noHandler: () => Promise<void>;
    },
): Promise<void> {
    const { mode } = ctx;

    // A bot-wide ban (/bot ban) wins over everything - the user only ever gets the ban message.
    const banned = await botBanReply(ctx.user.id);
    if (banned) {
        await ctx.reply(banned, { ephemeral: true });
        return;
    }

    if (def.guildOnly && (!ctx.guild || !ctx.member)) {
        await ctx.reply(errorReply(GUILD_ONLY), { ephemeral: true });
        return;
    }

    const group = ctx.args.getSubcommandGroup();
    const sub = ctx.args.getSubcommand();
    const guardError = await checkGuards({ user: ctx.user, member: ctx.member, path: subcommandKey(group, sub) }, def);
    if (guardError) {
        await ctx.reply(invoke.guardFailure(guardError), { ephemeral: true });
        return;
    }

    if (mode === "prefix" && !sub && hasSubcommands(def) && def.onMissingSubcommand !== "run") {
        await ctx.replyUsage();
        return;
    }

    const key = subcommandKey(group, sub);
    if (!isAllowed(def, mode, key)) {
        const path = [def.name, group, sub].filter(Boolean).join(" ");
        const where =
            mode === "prefix"
                ? `a slash command: \`/${path}\``
                : `a prefix command: \`${ctx.guild ? await getGuildPrefix(ctx.guild.id) : config.bot.defaultPrefix}${path}\``;
        await ctx.reply(errorReply(`This command is only available as ${where}.`), { ephemeral: true });
        return;
    }

    // Last, so a use that was refused above costs nothing.
    const rule = commandCooldown(def, key);
    if (rule) {
        const verdict = takeCooldown(rule, { userId: ctx.user.id, guildId: ctx.guild?.id });
        if (!verdict.ok) {
            // Prefix hears it once. An interaction always needs an answer.
            if (mode === "slash" || verdict.first) await ctx.reply(errorReply(cooldownText(rule, verdict.waitMs)), { ephemeral: true });
            return;
        }
    }

    const handler = selectHandler(def, mode);
    if (handler.kind === "run") {
        // guildOnly was checked above, so a GuildCommandContext is guaranteed when the def asks for one.
        await (def.run as (ctx: CommandContext) => Promise<void>)(ctx);
    } else if (handler.kind === "none") {
        await invoke.noHandler();
    } else {
        await invoke.override();
    }
}

/** Usage for `mode`, with the framework's flag-style setting (prefix only). */
function usageFor(def: CommandDefinition, invokePrefix: string, group: string | null, mode: CommandMode): ReplyPayload | null {
    return buildUsagePayload(def, invokePrefix, group, mode, mode === "prefix" && config.bot.allowArgsAsFlags);
}

/**
 * A failure after dispatch started, answered as `describeFailure` says: an unexpected one carries the
 * invocation id, so a user's screenshot or report leads straight to the log lines.
 */
async function reportFailure(
    err: unknown,
    trace: TraceContext,
    cog: string | undefined,
    argsText: string,
    reply: (payload: ReplyPayload) => Promise<unknown>,
): Promise<string> {
    const failure = describeFailure(err, { ref: trace.ref, userId: trace.userId ?? "", cog });
    if (failure.kind !== "user") logger.error(err instanceof Error ? err : new Error(String(err)));
    await reply(failurePayload(failure)).catch(() => {});
    if (failure.kind === "internal") return "error";
    // What was parsed goes to the log, so a misparse (e.g. `biome:X` typed on prefix, which is
    // positional) is easy to spot.
    return `${failure.kind}-error: ${failure.text}${argsText ? ` (args: ${argsText})` : ""}`;
}

/** The trace of one invocation: who, where, which command path - every log line below it carries this. */
function invocationTrace(def: CommandDefinition, ctx: CommandContext): TraceContext {
    // Subcommand names are read defensively: a malformed invocation must still get a trace.
    const path = [def.name, safe(() => ctx.args.getSubcommandGroup()), safe(() => ctx.args.getSubcommand())].filter(Boolean).join(" ");
    return {
        ref: newTraceRef(),
        command: path,
        mode: ctx.mode,
        userId: ctx.user.id,
        userTag: ctx.user.username,
        guildId: ctx.guild?.id,
    };
}

function safe<T>(fn: () => T): T | null {
    try {
        return fn();
    } catch {
        return null;
    }
}

/**
 * Runs one invocation inside its trace - the "command log": "invoked", then "replied in Xms" at the
 * first reply (the latency the user feels; logged by the context's onFirstReply), then how it ended
 * (ok / user-error / error) and the TOTAL time. The total includes any View the command awaited
 * (`ctx.open` resolves only when the View closes), so it can be long without anything being slow -
 * the View's own "closed: <reason>" line explains it. Errors reach the user through `reply`.
 */
async function runInvocation(
    trace: TraceContext,
    cog: string | undefined,
    started: number,
    ctx: CommandContext,
    dispatchIt: () => Promise<void>,
    reply: (payload: ReplyPayload) => Promise<unknown>,
): Promise<void> {
    await runWithTrace(trace, async () => {
        const argsText = safe(() => ctx.args.describe());
        // Always "invoked with ...", so a trace can tell "no arguments" from an older log that never recorded them.
        commandLogger.info(`invoked with ${argsText || "no arguments"}`);
        let outcome = "ok";
        try {
            await dispatchIt();
        } catch (err) {
            outcome = await reportFailure(err, trace, cog, argsText ?? "", reply);
        } finally {
            // "ok in 12ms" / "user-error: <message> (args: ...) in 12ms" / "error in 12ms"
            const [kind, ...detail] = outcome.split(": ");
            commandLogger.info(`${kind} in ${Date.now() - started}ms${detail.length ? `: ${detail.join(": ")}` : ""}`);
        }
    });
}

// ─── Command Handlers ─────────────────────────────────────────────────────────

export function registerCommandHandlers(client: BotClient): void {
    // ── Prefix ────────────────────────────────────────────────────────────────
    client.on(Events.MessageCreate, async (message: Message) => {
        if (message.author.bot || !message.guild) return;

        const prefix = await getGuildPrefix(message.guild.id);
        if (!message.content.startsWith(prefix)) return;

        const [commandName, ...typedArgs] = parseArgs(message.content.slice(prefix.length).trim());
        if (!commandName) return;

        const command = client.commands.get(commandName.toLowerCase());
        if (!command) return;
        if (isUnknownTo(command, message.author.id)) return;
        // Silent, like an unknown name: another bot may own this command here.
        if (!isCommandEnabled(command, message.guild.id)) return;
        // A slash-only command (or a context-menu entry) doesn't exist on prefix at all - ignored like an unknown name.
        if (effectiveMode(command, null) === "slash") return;
        if (selectHandler(command, "prefix").kind === "none") return; // Command doesn't support prefix

        // Before anything that asks Discord or the database, and also for a command that is then refused: that answer costs the same.
        const slot = takeCommandSlot(message.author.id);
        if (!slot.ok) {
            if (!slot.first || !canAnswerIn(message)) return;
            await createPrefixContext(message, new PrefixArgs([], [], message.guild, client), client, prefix)
                .reply(errorReply(slowDownText(slot.waitMs)), { ephemeral: true, ttlMs: config.ui.slowDownNoticeMs })
                .catch(() => {});
            return;
        }

        const rawArgs = await withReplyUser(command, message, typedArgs);
        const namedOnly = new Set(command.prefixNamedOnly);
        const schema = command.options ? deriveSchema(command.options, namedOnly) : [];
        const subcommandMap = command.options ? deriveSubcommandSchema(command.options, namedOnly) : undefined;
        const args = new PrefixArgs(rawArgs, schema, message.guild, client, subcommandMap);
        const started = Date.now();
        const { guild, channel } = message;
        const notifyPrefix = () =>
            void sendPrefixNotice({
                guildId: guild.id,
                prefix,
                command: command.name,
                send: async (payload) => channel.isSendable() && canAnswerIn(message) && (await channel.send(payload)),
            });
        const ctx: CommandContext = createPrefixContext(message, args, client, prefix, {
            onFirstReply: () => {
                commandLogger.info(`replied in ${Date.now() - started}ms`);
                notifyPrefix();
            },
            usage: () => usageFor(command, prefix, args.getSubcommandGroup(), "prefix"),
        });

        await runInvocation(
            invocationTrace(command, ctx),
            command.cog,
            started,
            ctx,
            () =>
                dispatch(command, ctx, {
                    guardFailure: (guardError) => errorReply(`Error! ${getFailureQuip()}\n${guardError}`),
                    override: () => (command.executeAsPrefix as NonNullable<typeof command.executeAsPrefix>)(message, args, client),
                    noHandler: async () => {},
                }),
            (payload) => ctx.reply(payload, { ephemeral: true }),
        );
        // For a command that answered without `ctx.reply`.
        notifyPrefix();
    });

    // ── Autocomplete ──────────────────────────────────────────────────────────
    client.on(Events.InteractionCreate, async (interaction) => {
        if (!interaction.isAutocomplete()) return;

        const command = client.commands.get(interaction.commandName);
        const handler = command?.executeAutocomplete;
        if (!command || !handler) return;
        if (!isCommandEnabled(command, interaction.guildId)) {
            await interaction.respond([]).catch(() => {});
            return;
        }

        try {
            // Suggestions can show what the command would, so they follow the same rules.
            const path = command.staff
                ? subcommandKey(interaction.options.getSubcommandGroup(false), interaction.options.getSubcommand(false))
                : null;
            const member = cachedMember(interaction.member);
            if ((await checkGuards({ user: interaction.user, member, path }, command)) !== null) {
                await interaction.respond([]);
                return;
            }
            await handler(interaction, client);
        } catch (err) {
            logger.error(err instanceof Error ? err : new Error(String(err)), { command: interaction.commandName });
            await interaction.respond([]).catch(() => {});
        }
    });

    // ── Slash ─────────────────────────────────────────────────────────────────
    client.on(Events.InteractionCreate, async (interaction) => {
        if (!interaction.isChatInputCommand() && !interaction.isContextMenuCommand()) return;

        const command = client.commands.get(interaction.commandName);
        const menu = interaction.isUserContextMenuCommand() ? "user" : interaction.isMessageContextMenuCommand() ? "message" : undefined;
        if (!command || command.contextMenu !== menu || isUnknownTo(command, interaction.user.id)) {
            const unknown = errorReply("Unknown command.");
            await interaction.reply({ ...unknown, flags: unknown.flags | MessageFlags.Ephemeral });
            return;
        }

        // Discord's list can be behind the switch for a moment.
        if (!isCommandEnabled(command, interaction.guildId)) {
            const off = errorReply(isOffBotWide(command.cog) ? "This command is turned off." : MODULE_OFF);
            await interaction.reply({ ...off, flags: off.flags | MessageFlags.Ephemeral });
            return;
        }

        const slot = takeCommandSlot(interaction.user.id);
        if (!slot.ok) {
            const slow = errorReply(slowDownText(slot.waitMs));
            await interaction.reply({ ...slow, flags: slow.flags | MessageFlags.Ephemeral }).catch(() => {});
            return;
        }

        // A user context-menu interaction goes through the slash path: its options resolver carries
        // the clicked user as the "user" option, and has no subcommands - the context's args read it as-is.
        // A message one goes the same way; its args expose the clicked message's id.
        const slash = interaction as ChatInputCommandInteraction;
        const started = Date.now();
        const ctx: CommandContext = createSlashContext(slash, client, {
            onFirstReply: () => commandLogger.info(`replied in ${Date.now() - started}ms`),
            usage: () => usageFor(command, "/", slash.options.getSubcommandGroup(false), "slash"),
        });
        const overrode = selectHandler(command, "slash").kind === "override-slash";

        // An override replies on the raw interaction, so ctx doesn't know its state - pick the call from the interaction itself.
        const reply = overrode
            ? (payload: ReplyPayload) => {
                  const body = { ...(typeof payload === "string" ? { content: payload } : payload), ephemeral: true };
                  return interaction.replied || interaction.deferred ? interaction.followUp(body) : interaction.reply(body);
              }
            : (payload: ReplyPayload) => ctx.reply(payload, { ephemeral: true });

        await runInvocation(
            invocationTrace(command, ctx),
            command.cog,
            started,
            ctx,
            () =>
                dispatch(command, ctx, {
                    guardFailure: (guardError) => errorReply(`${getFailureQuip()}\n${guardError}`),
                    override: () =>
                        (command.executeAsSlash as NonNullable<typeof command.executeAsSlash>)(
                            interaction as ChatInputCommandInteraction,
                            client,
                        ),
                    noHandler: async () => {
                        await reply(errorReply("This command is not available as a slash command."));
                    },
                }),
            reply,
        );
    });
}
