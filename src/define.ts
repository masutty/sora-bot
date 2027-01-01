import { aliasCommands } from "./core/command/command-aliases";
import type { CommandContext, GuildCommandContext } from "./core/command/command-context";
import type { Cog, CommandDefinition, CommandDefinitionBase } from "./types";

// The framework's public surface - modules import from "@/define", never from "@/core/*" directly.
export { type CommandArgs, requireSnowflake } from "./core/command/command-args";
export type { CommandContext, GuildCommandContext, ReplyOptions, ReplyPayload } from "./core/command/command-context";
export { buildHelpContainer } from "./core/command/command-usage";
export type { PrefixArgs } from "./core/command/prefix-args";
export { UserFacingError } from "./core/command/user-facing-error";
export { type ComponentDefinition, defineComponent } from "./core/component/component-router";
export { type CooldownActor, type CooldownRule, useCooldown } from "./core/limits/cooldown";
export { isModuleEnabled } from "./core/modules/module-state";
export { batchEta, type RoleBatchResult, type RoleChange, roleBatchBacklog, runRoleBatch } from "./core/roles/role-batch";
export { handOutProblem, isStaffRole, type StaffRoleReader } from "./core/roles/staff-roles";
export { type ConfirmField, type ConfirmOptions, type ConfirmState, confirm } from "./core/view/confirm";
export {
    /** TEST-ONLY: an in-memory View transport + manual clock, to test a module's Views (`fake.run(view, input)`). */
    createFakeTransport as createFakeViewTransport,
    type FakeTransport as FakeViewTransport,
    type ManualClock as FakeViewClock,
} from "./core/view/fake-transport";
export { addDivider, addItems, type Item } from "./core/view/item-list";
export { memberGuard, ownerGuard } from "./core/view/member-guard";
export { waitForModal } from "./core/view/modal-waits";
export { type PaginateOptions, type PaginationHandlersOptions, paginate, paginationHandlers, paginationRow } from "./core/view/paginate";
export { type RunViewOptions, runView } from "./core/view/run-view";
export { type TabRender, type TabSpec, type TabsOptions, tabs } from "./core/view/tabs";
export {
    type AnySelect,
    defineView,
    type HandlerContext,
    type HandlerResult,
    type ModalSpec,
    type RenderKit,
    type ViewDefinition,
    type ViewPayload,
    type ViewRender,
} from "./core/view/view";
export { defineWorker, type WorkerDefinition } from "./core/worker/worker";
export type {
    Cog,
    CogAuthor,
    CogToggle,
    CommandDefinition,
    CommandModes,
} from "./types";

/**
 * Declares a command. Overloaded so `run`'s `ctx` is typed by `guildOnly`: with
 * `guildOnly: true` it's a GuildCommandContext (guild/member non-null), otherwise a CommandContext.
 */
export function defineCommand(
    def: CommandDefinitionBase & { guildOnly: true; run?: (ctx: GuildCommandContext) => Promise<void> },
): CommandDefinition;
export function defineCommand(
    def: CommandDefinitionBase & { guildOnly?: false; run?: (ctx: CommandContext) => Promise<void> },
): CommandDefinition;
export function defineCommand(def: CommandDefinition): CommandDefinition {
    // Sync name/description into the SlashCommandBuilder
    if (def.options) {
        def.options.setName(def.name).setDescription(def.description);
    }

    return { showOnHelp: false, ...def } as CommandDefinition;
}

// The folder name doesn't matter: a cog is identified only by `name` (unique across all cogs).
// Each command's `aliases` become commands of the cog here, so loading, conflicts and checks see them.
export function defineCog(cog: Cog): Cog {
    if (!cog.commands) return cog;
    return { ...cog, commands: cog.commands.flatMap((cmd) => [cmd, ...aliasCommands(cmd)]) };
}
