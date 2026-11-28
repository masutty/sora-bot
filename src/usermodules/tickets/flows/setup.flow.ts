import { ButtonStyle, ChannelType, ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import {
    defineView,
    type FlowStep,
    flow,
    type GuildCommandContext,
    navHandlers,
    navRow,
    type RenderKit,
    type StepResult,
    type ViewDefinition,
    type ViewPayload,
} from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import * as guildRepo from "../repository/guilds.repository";
import * as panelRepo from "../repository/panels.repository";
import * as typeRepo from "../repository/types.repository";
import { mergeAuthorPerms } from "../services/author-perms";
import { formatMissing, logChannelMissing, missingPerms, panelChannelMissing } from "../services/bot-perms";
import { ticketOverwrites } from "../services/overwrites";
import { defaultPanelDeps, type PanelService, panelService } from "../services/panel.service";
import { settings } from "../settings";
import type { GuildRow, TypeRow } from "../types";

/** Bot permissions in one place, or null when the place can't be found. */
export interface PermProbe {
    have: bigint;
    name: string;
}

/** Everything the setup needs from the outside, injected so tests never touch the database or Discord. */
export interface SetupDeps {
    getGuild(guildId: string): Promise<GuildRow>;
    upsertGuild(guildId: string, patch: guildRepo.GuildPatch): Promise<GuildRow>;
    listTypes(guildId: string): Promise<TypeRow[]>;
    insertType(guildId: string, data: typeRepo.NewType): Promise<TypeRow>;
    addEntry(panelId: number, typeId: number): Promise<unknown>;
    panels: Pick<PanelService, "createPanel" | "publishPanel">;
    botId: string;
    /** The bot's permissions in a channel or category. */
    channelPerms(channelId: string): Promise<PermProbe | null>;
    /** The bot's server-wide permissions, used when no category is chosen. */
    guildPerms(): Promise<PermProbe>;
}

/** Handed to every step: where the command ran. */
export interface SetupContext {
    guildId: string;
    /** The channel the command ran in: the default panel channel. */
    channelId: string;
}

/** What the admin picked. `undefined` keeps the current saved value (the default). */
interface Choices {
    panelChannelId?: string;
    categoryId?: string;
    staffRoleIds?: string[];
    adminRoleIds?: string[];
    logChannelId?: string;
}

const NONE = "None";
const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const TOTAL = 6;

const channelLabel = (id: string | null | undefined) => (id ? `<#${id}>` : NONE);
const rolesLabel = (ids: readonly string[]) => (ids.length > 0 ? ids.map((id) => `<@&${id}>`).join(", ") : NONE);

function stepPayload(step: number, title: string, lines: string[], rows: NonNullable<ViewPayload["components"]>): ViewPayload {
    const container = new ContainerBuilder().setAccentColor(settings.accentColor);
    container.addTextDisplayComponents((td) => td.setContent(`## Setup ${step}/${TOTAL}: ${title}`));
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents((td) => td.setContent(lines.map((l) => `- ${l}`).join("\n")));
    return { flags: MessageFlags.IsComponentsV2, components: [container, ...rows], allowedMentions: NO_PINGS };
}

interface PickSpec {
    key: string;
    step: number;
    title: string;
    /** Bullets: the current value and the default Skip falls back to. */
    lines(guild: GuildRow, context: SetupContext, choices: Choices): string[];
    select(kit: RenderKit): ReturnType<RenderKit["row"]>;
    /** Stores the picked ids, or clears the pick (undefined) on Skip. */
    store(choices: Choices, values: string[] | undefined): void;
}

function pickStep(deps: SetupDeps, choices: Choices, spec: PickSpec): FlowStep<SetupContext> {
    interface State {
        guild: GuildRow;
        context: SetupContext;
    }
    return defineView<State, StepResult, SetupContext>({
        name: `tickets.setup.${spec.key}`,
        initial: async (context) => ({ guild: await deps.getGuild(context.guildId), context }),
        render: (state, kit) =>
            stepPayload(spec.step, spec.title, spec.lines(state.guild, state.context, choices), [
                spec.select(kit),
                navRow(kit, { canBack: spec.step > 1, skipLabel: "Skip" }),
            ]),
        on: {
            pick: (c) => {
                spec.store(choices, c.values);
                c.done({ kind: "ok" });
            },
            ...navHandlers<State>(),
            skip: (c) => {
                spec.store(choices, undefined);
                c.done({ kind: "skip" });
            },
        },
    });
}

const channelSelect = (kit: RenderKit, placeholder: string, types: ChannelType[]) =>
    kit.row(kit.channelSelect("pick", (s) => s.setChannelTypes(types).setMinValues(1).setMaxValues(1).setPlaceholder(placeholder)));

const roleSelect = (kit: RenderKit, placeholder: string) =>
    kit.row(kit.roleSelect("pick", (s) => s.setMinValues(1).setMaxValues(25).setPlaceholder(placeholder)));

function pickSteps(deps: SetupDeps, choices: Choices): FlowStep<SetupContext>[] {
    return [
        pickStep(deps, choices, {
            key: "panel-channel",
            step: 1,
            title: "Panel channel",
            lines: (_g, ctx, c) => [
                `**Selected**: ${channelLabel(c.panelChannelId ?? ctx.channelId)}`,
                `**Default**: ${channelLabel(ctx.channelId)}`,
            ],
            select: (kit) => channelSelect(kit, "Select the panel channel", TEXT_CHANNELS),
            store: (c, v) => {
                c.panelChannelId = v?.[0];
            },
        }),
        pickStep(deps, choices, {
            key: "category",
            step: 2,
            title: "Category",
            lines: (g, _ctx, c) => [`**Selected**: ${channelLabel(c.categoryId ?? g.default_category_id)}`, `**Default**: ${NONE}`],
            select: (kit) => channelSelect(kit, "Select the ticket category", [ChannelType.GuildCategory]),
            store: (c, v) => {
                c.categoryId = v?.[0];
            },
        }),
        pickStep(deps, choices, {
            key: "staff-roles",
            step: 3,
            title: "Staff roles",
            lines: (g, _ctx, c) => [`**Selected**: ${rolesLabel(c.staffRoleIds ?? g.staff_role_ids)}`, `**Default**: ${NONE}`],
            select: (kit) => roleSelect(kit, "Select staff roles"),
            store: (c, v) => {
                c.staffRoleIds = v;
            },
        }),
        pickStep(deps, choices, {
            key: "admin-roles",
            step: 4,
            title: "Ticket Admin roles",
            lines: (g, _ctx, c) => [`**Selected**: ${rolesLabel(c.adminRoleIds ?? g.admin_role_ids)}`, `**Default**: ${NONE}`],
            select: (kit) => roleSelect(kit, "Select Ticket Admin roles"),
            store: (c, v) => {
                c.adminRoleIds = v;
            },
        }),
        pickStep(deps, choices, {
            key: "log-channel",
            step: 5,
            title: "Log channel",
            lines: (g, _ctx, c) => [`**Selected**: ${channelLabel(c.logChannelId ?? g.log_channel_id)}`, `**Default**: ${NONE}`],
            select: (kit) => channelSelect(kit, "Select the log channel", TEXT_CHANNELS),
            store: (c, v) => {
                c.logChannelId = v?.[0];
            },
        }),
    ];
}

/** The saved values with the picks applied. Skipped steps keep what the guild has now. */
function resolve(guild: GuildRow, context: SetupContext, choices: Choices) {
    return {
        panelChannelId: choices.panelChannelId ?? context.channelId,
        categoryId: choices.categoryId ?? guild.default_category_id,
        staffRoleIds: choices.staffRoleIds ?? guild.staff_role_ids,
        adminRoleIds: choices.adminRoleIds ?? guild.admin_role_ids,
        logChannelId: choices.logChannelId ?? guild.log_channel_id,
    };
}

type Resolved = ReturnType<typeof resolve>;

async function warnings(deps: SetupDeps, context: SetupContext, guild: GuildRow, r: Resolved): Promise<string[]> {
    const out: string[] = [];

    const panel = await deps.channelPerms(r.panelChannelId);
    if (!panel) out.push(`I can't see <#${r.panelChannelId}>.`);
    else out.push(formatMissing(panelChannelMissing(panel.have), `#${panel.name}`, "post panels") ?? "");

    if (r.logChannelId) {
        const log = await deps.channelPerms(r.logChannelId);
        if (!log) out.push(`I can't see <#${r.logChannelId}>.`);
        else out.push(formatMissing(logChannelMissing(log.have), `#${log.name}`, "post logs") ?? "");
    }

    let target: PermProbe | null = null;
    if (r.categoryId) {
        target = await deps.channelPerms(r.categoryId);
        if (!target) out.push(`I can't see <#${r.categoryId}>.`);
    }
    target ??= await deps.guildPerms();
    const overwrites = ticketOverwrites({
        guild: { guild_id: context.guildId, admin_role_ids: r.adminRoleIds, staff_role_ids: r.staffRoleIds },
        type: null,
        authorId: "0",
        botId: deps.botId,
        authorPerms: mergeAuthorPerms(guild.author_perms),
    });
    out.push(formatMissing(missingPerms(target.have, overwrites), target.name, "open tickets") ?? "");

    return out.filter(Boolean);
}

function previewStep(deps: SetupDeps, choices: Choices): FlowStep<SetupContext> {
    interface State {
        lines: string[];
        warnings: string[];
    }
    return defineView<State, StepResult, SetupContext>({
        name: "tickets.setup.preview",
        initial: async (context) => {
            const guild = await deps.getGuild(context.guildId);
            const r = resolve(guild, context, choices);
            return {
                lines: [
                    `**Panel channel**: ${channelLabel(r.panelChannelId)}`,
                    `**Category**: ${channelLabel(r.categoryId)}`,
                    `**Staff roles**: ${rolesLabel(r.staffRoleIds)}`,
                    `**Ticket Admin roles**: ${rolesLabel(r.adminRoleIds)}`,
                    `**Log channel**: ${channelLabel(r.logChannelId)}`,
                ],
                warnings: await warnings(deps, context, guild, r),
            };
        },
        render: (state, kit) => {
            const lines = state.warnings.length > 0 ? [...state.lines, ...state.warnings.map((w) => `⚠️ ${w}`)] : state.lines;
            return stepPayload(6, "Confirm", lines, [
                navRow(kit, {
                    canBack: true,
                    skipLabel: false,
                    extra: [kit.button("confirm", (b) => b.setLabel("Confirm").setStyle(ButtonStyle.Success))],
                }),
            ]);
        },
        on: {
            confirm: (c) => c.done({ kind: "ok" }),
            ...navHandlers<State>(),
        },
    });
}

/** Saves the settings, seeds the default type, builds the panel and posts it. */
async function finish(deps: SetupDeps, context: SetupContext, choices: Choices): Promise<ViewPayload> {
    const { guildId } = context;
    const guild = await deps.getGuild(guildId);
    const r = resolve(guild, context, choices);

    await deps.upsertGuild(guildId, {
        default_category_id: r.categoryId,
        staff_role_ids: r.staffRoleIds,
        admin_role_ids: r.adminRoleIds,
        log_channel_id: r.logChannelId,
    });

    if ((await deps.listTypes(guildId)).length === 0) {
        await deps.insertType(guildId, {
            name: settings.defaultTypeName,
            emoji: settings.defaultTypeEmoji,
            welcome_message: settings.defaultWelcome,
        });
    }

    const saved = ["Settings saved."];
    const created = await deps.panels.createPanel(guildId, "Support", { layout: "classic" });
    if (!created.ok) return EmbedFormatter.warn([...saved, `**Panel not posted**: ${created.reason}`].map((l) => `- ${l}`).join("\n"));

    for (const type of (await deps.listTypes(guildId)).filter((t) => t.enabled)) await deps.addEntry(created.panel.id, type.id);

    const published = await deps.panels.publishPanel(created.panel.id, r.panelChannelId);
    if (!published.ok) return EmbedFormatter.warn([...saved, `**Panel not posted**: ${published.reason}`].map((l) => `- ${l}`).join("\n"));

    const messageId = published.panel.message_id;
    const link = messageId ? `https://discord.com/channels/${guildId}/${r.panelChannelId}/${messageId}` : channelLabel(r.panelChannelId);
    return EmbedFormatter.success([...saved, `**Panel**: ${link}`].map((l) => `- ${l}`).join("\n"));
}

/** `/ticket setup`: six steps on one ephemeral message, then saves and posts the first panel. */
export function setupFlow(
    deps: SetupDeps,
    context: SetupContext,
): ViewDefinition<{ index: number; final?: ViewPayload }, "finished" | "cancelled", void> {
    const choices: Choices = {};
    return flow<SetupContext>({
        name: "tickets.setup",
        context,
        steps: [...pickSteps(deps, choices), previewStep(deps, choices)],
        onFinish: (ctx) => finish(deps, ctx, choices),
        onCancel: EmbedFormatter.info("Setup cancelled."),
        onTimeout: EmbedFormatter.info("Setup timed out."),
    });
}

/** Where the command ran, for the default panel channel. */
export function buildSetupContext(ctx: GuildCommandContext): SetupContext {
    const channelId = ctx.raw.kind === "slash" ? ctx.raw.interaction.channelId : ctx.raw.message.channelId;
    return { guildId: ctx.guild.id, channelId };
}

/** The real repositories, panel service and Discord permission probes for a guild command. */
export function buildSetupDeps(ctx: GuildCommandContext): SetupDeps {
    const panelDeps = defaultPanelDeps(ctx.client);
    return {
        getGuild: guildRepo.getGuild,
        upsertGuild: guildRepo.upsertGuild,
        listTypes: typeRepo.listTypes,
        insertType: typeRepo.insertType,
        addEntry: panelRepo.addEntry,
        panels: panelService(panelDeps),
        botId: ctx.client.user?.id ?? "",
        channelPerms: panelDeps.channelPerms,
        async guildPerms() {
            const me = ctx.guild.members.me ?? (await ctx.guild.members.fetchMe());
            return { have: me.permissions.bitfield, name: ctx.guild.name };
        },
    };
}
