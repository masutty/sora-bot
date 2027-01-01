import type { GuildCommandContext, ViewDefinition } from "@/define";
import * as guildRepo from "../repository/guilds.repository";
import * as typeRepo from "../repository/types.repository";
import { configWrites } from "../services/config.service";
import { existsIn } from "../services/live";
import { defaultPanelDeps, panelService, panelWrites } from "../services/panel.service";
import type { PermProber } from "../services/predict";
import { createCategory, createLogChannel, createPanelChannel, createStaffRole, setupReads } from "../services/setup.service";
import { defaultTicketDeps, syncStaffOverwrites } from "../services/ticket.service";
import { actorOf } from "./guard";
import { buildPanelManagerDeps, panelManagerView } from "./panel-manager.view";
import { type SettingsState, settingsView } from "./settings.view";
import { type SetupInput, type SetupState, setupView } from "./setup.view";

/** The bot's permissions and the roles of the server, for the permission warnings. */
function probeOf(ctx: GuildCommandContext): PermProber {
    const panelDeps = defaultPanelDeps(ctx.client);
    return {
        botId: ctx.client.user?.id ?? "",
        channelPerms: panelDeps.channelPerms,
        async guildPerms() {
            const me = ctx.guild.members.me ?? (await ctx.guild.members.fetchMe());
            return { have: me.permissions.bitfield, name: ctx.guild.name };
        },
        roles: (ids) =>
            ids.flatMap((id) => {
                const role = ctx.guild.roles.cache.get(id);
                return role ? [{ id, mentionable: role.mentionable }] : [];
            }),
    };
}

/** What settings and the setup share. */
function sharedDeps(ctx: GuildCommandContext) {
    return {
        guildId: ctx.guild.id,
        who: actorOf(ctx.guild, ctx.user.id, guildRepo.getGuild),
        exists: existsIn(ctx.guild),
        getGuild: guildRepo.getGuild,
        upsertGuild: configWrites.upsertGuild,
        listTypes: typeRepo.listTypes,
        insertType: configWrites.insertType,
        listPanels: setupReads.listPanels,
        probe: probeOf(ctx),
        resyncRoles: (id: string) => syncStaffOverwrites(defaultTicketDeps(ctx.client), id),
    };
}

/** The settings and the setup open each other, so both are wired here. */
export function settingsFor(ctx: GuildCommandContext): ViewDefinition<SettingsState, void, void> {
    return settingsView({
        ...sharedDeps(ctx),
        updateType: configWrites.updateType,
        deleteType: configWrites.deleteType,
        moveType: configWrites.moveType,
        duplicateType: configWrites.duplicateType,
        panels: panelService(defaultPanelDeps(ctx.client)),
        openPanels: async (c) => {
            await c.open(panelManagerView(buildPanelManagerDeps(ctx)), undefined);
        },
        openSetup: async (c) => {
            await c.open(setupFor(ctx), { fromSettings: true });
        },
    });
}

export function setupFor(ctx: GuildCommandContext): ViewDefinition<SetupState, void, SetupInput> {
    return setupView({
        ...sharedDeps(ctx),
        listEntries: setupReads.listEntries,
        addEntry: panelWrites.addEntry,
        panels: panelService(defaultPanelDeps(ctx.client)),
        createCategory: () => createCategory(ctx.guild),
        createPanelChannel: () => createPanelChannel(ctx.guild),
        createStaffRole: () => createStaffRole(ctx.guild),
        createLogChannel: (roleIds) => createLogChannel(ctx.guild, roleIds),
        openSettings: async (c) => {
            await c.open(settingsFor(ctx), undefined);
        },
    });
}
