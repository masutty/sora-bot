import type {
    AutocompleteInteraction,
    ChatInputCommandInteraction,
    ClientEvents,
    GuildMember,
    Message,
    PermissionResolvable,
    SlashCommandBuilder,
    SlashCommandOptionsOnlyBuilder,
    SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";
import type { BotClient } from "../core/bot-client";
import type { CommandContext, GuildCommandContext } from "../core/command/command-context";
import type { PrefixArgs } from "../core/command/prefix-args";
import type { ComponentDefinition } from "../core/component/component-router";
import type { WorkerDefinition } from "../core/worker/worker";

export { PrefixArgs } from "../core/command/prefix-args";

// ─── Enums ────────────────────────────────────────────────────────────────────

export enum CommandCategory {
    GENERAL = "GENERAL",
    ADMIN = "ADMIN",
    MODERATION = "MODERATION",
    FUN = "FUN",
    UTILITY = "UTILITY",
    MUSIC = "MUSIC",
    ECONOMY = "ECONOMY",
}

// ─── Command Definition ───────────────────────────────────────────────────────

/** Where a command (or one subcommand) can be invoked. */
export type CommandModes = "both" | "slash" | "prefix";

/** Who besides Administrator may use an `adminOnly` command, through roles the server picked. */
export interface StaffAccess {
    /**
     * The server picked such roles: there, `/` and Apps show the command to everyone (Discord can't
     * filter by role) and the guard refuses the rest. Read while building the slash body, so it can't
     * be async; request a slash sync when the answer changes.
     */
    openIn(guildId: string): boolean;
    /** Whether a member without Administrator may run it. `path` is `"sub"`, `"group:sub"`, or null when no subcommand is known (help, search). */
    allows(member: GuildMember, path: string | null): boolean;
}

/**
 * A command, declared with `defineCommand`. Write ONE `run(ctx)` - it serves both slash and
 * prefix through `CommandContext` (`ctx.args`, `ctx.reply`, `ctx.defer`). The framework handles,
 * before `run` is called: guild-only, guards, prefix usage for a missing/unknown subcommand, and
 * `modes`. After: a thrown `UserFacingError` is shown verbatim; anything else is logged + a quip.
 *
 * Precedence: `executeAsSlash`/`executeAsPrefix`, when present, replace `run` in THAT mode only -
 * an escape hatch for the rare truly different flow. Prefer `modes`/`subcommandModes`, or
 * `ctx.raw`, over overriding.
 */
export interface CommandDefinitionBase {
    name: string;
    description: string;
    category?: CommandCategory;

    /**
     * Full SlashCommandBuilder — used for slash registration.
     * For prefix commands, arg names are derived from this builder's options.
     */
    options?: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;

    /** Whether this command appears in !help */
    showOnHelp?: boolean;

    /** Another name for that command: the help lists it next to that command instead of on its own. */
    aliasOf?: string;

    /** Set by the cog loader to its cog's `title`: the help groups commands by it. */
    module?: string;

    /** Set by the cog loader to its cog's `name`: the server's module switches go by it. */
    cog?: string;

    /**
     * Help and search: false hides the command from this member. For a rule the guards can't
     * express, like a role picked in the server's settings. The command still checks it when run.
     */
    visibleTo?: (member: GuildMember) => boolean | Promise<boolean>;

    /** Help: who can use the command, when the guards don't say it, e.g. "Needs a moderator role." */
    access?: string;

    // ── Restrictions ──────────────────────────────────────────────────────────
    botOwnerOnly?: boolean;
    adminOnly?: boolean;
    /** Opens an `adminOnly` command to roles the server picked. */
    staff?: StaffAccess;
    permissions?: PermissionResolvable[];
    allowedUsers?: string[];

    // ── Handlers ──────────────────────────────────────────────────────────────

    /**
     * Slash command handler.
     * Receives the raw discord.js interaction — full type safety, no wrapper.
     */
    executeAsSlash?: (interaction: ChatInputCommandInteraction, client: BotClient) => Promise<void>;

    /**
     * Prefix command handler.
     * Receives the raw Message plus a PrefixArgs helper derived from the builder schema.
     */
    executeAsPrefix?: (message: Message, args: PrefixArgs, client: BotClient) => Promise<void>;

    /** Where the command exists at all. Default "both". "prefix" = never registered as a slash command. */
    modes?: CommandModes;

    /**
     * "user" registers the command as a user context-menu entry (right-click a user → Apps → `name`)
     * instead of a slash command - `name` is the label shown there, `description` is unused. It runs
     * through the same guards and `run` as a slash command; the clicked user is `ctx.args.getUser("user")`
     * / `getMember("user")`. "message" does the same for a message (right-click a message → Apps →
     * `name`), read with `ctx.args.getTargetMessageId()`. Never available on prefix.
     */
    contextMenu?: "user" | "message";

    /**
     * Per-subcommand `modes`, keyed `"sub"`, `"group"` (applies to every sub in it) or `"group:sub"`
     * (most specific wins). A "prefix" subcommand is stripped from the slash registration; a "slash"
     * one answers prefix callers with "only available as a slash command".
     */
    subcommandModes?: Record<string, CommandModes>;

    /**
     * People can add the command to their account and use it anywhere: servers without the bot, DMs and
     * groups. There `ctx.guild` and `ctx.member` are null and the bot sees nothing but the interaction.
     * Global commands only, so the cog must have no `toggle`. The app needs "User Install" turned on.
     */
    userInstall?: boolean;

    /**
     * Subcommands that also exist as top-level commands: `aliases: ["balance"]` on `/bh` adds
     * `/balance` (and `!balance`), with the subcommand's options, running this command's `run` as
     * `/bh balance` would. `{ name: "bal", subcommand: "balance" }` registers it under another name.
     * Plain subcommands only. The alias inherits this command's guards and category, stays out of the
     * help list, and the help shows it next to the subcommand.
     */
    aliases?: Array<string | { name: string; subcommand: string }>;

    /**
     * Prefix invoked with no or an unknown subcommand: "usage" (default) replies with the
     * auto-generated usage and never calls `run`; "run" calls `run` anyway, with
     * `ctx.args.getSubcommand() === null` (and `getSubcommandGroup()` set for a bare group).
     */
    onMissingSubcommand?: "usage" | "run";

    /**
     * Prefix form only: options (`"<subcommand>:<option>"`, or `"<option>"` on a command without subcommands) that are never filled by position, only as
     * `name:value`. Keeps the last positional option greedy for free text (`!cmd sub @u any words`).
     */
    prefixNamedOnly?: string[];

    /**
     * Prefix form only: a user option, first by position, that a reply fills with the author of the
     * replied message when the invoker typed no user there (`reply` + `!warn 1x spam`).
     */
    prefixReplyUser?: string;

    /**
     * Autocomplete handler - called while the user types in an option with
     * `.setAutocomplete(true)` (e.g. an option whose choices come from an external API, so they
     * can't be fixed via `.addChoices()` at registration time). Without a handler, that option
     * never suggests anything.
     */
    executeAutocomplete?: (interaction: AutocompleteInteraction, client: BotClient) => Promise<void>;
}

/**
 * `guildOnly: true` -> registered for guilds only (hidden in DMs), a DM call is refused, and `run`
 * gets a `GuildCommandContext` (non-null `guild`/`member`).
 */
export type CommandDefinition = CommandDefinitionBase &
    (
        | { guildOnly: true; run?: (ctx: GuildCommandContext) => Promise<void> }
        | { guildOnly?: false; run?: (ctx: CommandContext) => Promise<void> }
    );

// ─── Cog (replaces ModuleDefinition) ─────────────────────────────────────────

export interface CogAuthor {
    name: string;
    id: bigint;
}

/** Lets each server switch a cog on and off in `/modules`. */
export interface CogToggle {
    /** Whether it is on in a server that never chose. */
    default: boolean;
    /** Events that still run when it is off, for cleaning up what it already made. */
    cleanupEvents?: (keyof ClientEvents)[];
    /** Off only hides its commands: its events and buttons keep working. */
    keepsRunning?: boolean;
}

/**
 * A Cog is a self-contained unit of bot functionality.
 * Each module folder exports a default Cog via `defineCog(...)`.
 */
export interface Cog {
    name: string;
    /** How the help names this cog's commands as a group. Defaults to `name`. */
    title?: string;
    description: string;
    authors: CogAuthor[];
    commands?: CommandDefinition[];
    events?: {
        [K in keyof ClientEvents]?: (client: BotClient, ...args: ClientEvents[K]) => void | Promise<void>;
    };
    /** Without it the cog is always on. Workers ignore the switch. */
    toggle?: CogToggle;
    /** SQL migration strings to run on load */
    migrations?: string[];
    /** Periodic background tasks - the framework starts each one on load, stops on unload/hot reload. */
    workers?: WorkerDefinition[];
    /** Persistent components (buttons/selects) - the framework routes every click to its owner. */
    components?: ComponentDefinition[];
    start?: (client: BotClient) => void | Promise<void>;
    stop?: (client: BotClient) => void | Promise<void>;
    onReady?: (client: BotClient) => void | Promise<void>;
}

// ─── Registry interface ───────────────────────────────────────────────────────

export interface CommandRegistry {
    get(name: string): CommandDefinition | undefined;
    set(name: string, command: CommandDefinition): void;
    getAll(): CommandDefinition[];
}

export interface GuildConfig {
    id: string;
    prefix: string;
    settings: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
}
