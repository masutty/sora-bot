import { ButtonStyle, ContainerBuilder, MessageFlags, PermissionFlagsBits } from "discord.js";
import {
    addDivider,
    addItems,
    confirm,
    defineView,
    type HandlerContext,
    type Item,
    paginationHandlers,
    paginationRow,
    type RenderKit,
    type ViewDefinition,
    type ViewRender,
} from "@/define";
import { EmbedFormatter } from "@/utils/format";
import { listAnd, permissionName } from "@/utils/permission-names";
import type { ConfigPatch } from "../repository/guilds.repository";
import { FLAG_KEYS, FLAGS, flagOn, OWNER_PERM_CHOICES, settings } from "../settings";
import { type FlagKey, type GuildConfig, type OwnerPerm, TempVcError } from "../types";

const FLAGS_PER_PAGE = 5;
const PAGES = Math.ceil(FLAG_KEYS.length / FLAGS_PER_PAGE);
const GREEN = 0x248046;
const RED = 0xda373c;
const CHOICES = Object.keys(OWNER_PERM_CHOICES) as OwnerPerm[];

export interface FlagsDeps {
    /** Saves the change and returns the new settings. */
    save(patch: ConfigPatch): Promise<GuildConfig>;
    /** Owner permissions the bot can't give, by name. */
    lacks(perms: OwnerPerm[]): string[];
    /** Of these permissions, the ones the person using the menu doesn't have, by name. */
    setterLacks(perms: OwnerPerm[]): Promise<string[]>;
}

interface FlagsState {
    config: GuildConfig;
    page: number;
    screen: "list" | "ownerPerms";
    /** Of the chosen owner permissions, the ones the bot can't give. */
    lacking: string[];
}

const title = (key: FlagKey) => `**${key}** (default: ${FLAGS[key].default ? "ON" : "OFF"})`;
const permLabel = (perm: OwnerPerm) => permissionName(PermissionFlagsBits[perm]);
const heading = (text: string) =>
    new ContainerBuilder().setAccentColor(settings.accentColor).addTextDisplayComponents((td) => td.setContent(text));
const backRow = (kit: RenderKit) => kit.row(kit.button("back", (b) => b.setLabel("Back")));

const toggleButton = (kit: RenderKit, key: FlagKey, on: boolean) =>
    kit.button(`toggle:${key}`, (b) => b.setLabel(on ? "Turn off" : "Turn on").setStyle(on ? ButtonStyle.Danger : ButtonStyle.Success));

function flagItem(config: GuildConfig, key: FlagKey, kit: RenderKit): Item {
    const on = flagOn(config, key);
    return {
        text: `\`${on ? "✅" : "❌"}\` ${title(key)}`,
        button: key === "OWNER_PERMS" ? kit.button("open:OWNER_PERMS", (b) => b.setLabel("Edit")) : toggleButton(kit, key, on),
        note: `-# **On:** ${FLAGS[key].on}\n-# **Off:** ${FLAGS[key].off}`,
    };
}

function listScreen({ config, page }: FlagsState, kit: RenderKit, back: boolean): ViewRender {
    const container = addDivider(heading("## Flags\nTurn optional features on or off for this server."));
    addItems(
        container,
        FLAG_KEYS.slice(page * FLAGS_PER_PAGE, (page + 1) * FLAGS_PER_PAGE).map((key) => flagItem(config, key, kit)),
    );
    const leave = back ? backRow(kit) : kit.row(kit.button("close", (b) => b.setLabel("Close")));
    addDivider(container).addActionRowComponents(leave);
    return { flags: MessageFlags.IsComponentsV2, components: [container, paginationRow(kit, page, PAGES)] };
}

function ownerPermsScreen({ config, lacking }: FlagsState, kit: RenderKit): ViewRender {
    const on = flagOn(config, "OWNER_PERMS");
    const container = addDivider(heading(`## ${title("OWNER_PERMS").replaceAll("**", "")}`));
    addItems(container, [
        {
            text: `**Status:** ${on ? "On" : "Off"}`,
            button: toggleButton(kit, "OWNER_PERMS", on),
            note: `-# ${on ? FLAGS.OWNER_PERMS.on : FLAGS.OWNER_PERMS.off}`,
        },
    ]);
    const missing = lacking.length ? `\n-# ⚠️ I need ${listAnd(lacking.map((name) => `**${name}**`))} in this server to give it.` : "";
    addDivider(container).addTextDisplayComponents((td) => td.setContent(`**Permissions for new owners**${missing}`));
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("perms", (s) =>
                s
                    .setMinValues(0)
                    .setMaxValues(CHOICES.length)
                    .setPlaceholder("None")
                    .addOptions(
                        CHOICES.map((perm) => {
                            const description = OWNER_PERM_CHOICES[perm];
                            return {
                                label: permLabel(perm),
                                value: perm,
                                default: config.owner_perms.includes(perm),
                                ...(description ? { description } : {}),
                            };
                        }),
                    ),
            ),
        ),
        backRow(kit),
    );
    return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

/**
 * Temp voice's flags, each with a Turn on / Turn off button that asks first; OWNER_PERMS has its own screen.
 * With `back`, the list has a Back button that returns the current settings.
 */
export function flagsView(deps: FlagsDeps, opts: { back: boolean }): ViewDefinition<FlagsState, GuildConfig, GuildConfig> {
    /** Otherwise someone could give themselves a permission by creating a channel. */
    const mustHold = async (perms: OwnerPerm[]) => {
        const missing = await deps.setterLacks(perms);
        if (missing.length)
            throw new TempVcError(`You need ${listAnd(missing.map((name) => `**${name}**`))} to give it to channel owners.`);
    };

    const toggle = (key: FlagKey) => async (c: HandlerContext<FlagsState, GuildConfig>) => {
        const enable = !flagOn(c.state.config, key);
        if (enable && key === "OWNER_PERMS") await mustHold(c.state.config.owner_perms);
        const label = enable ? "Turn on" : "Turn off";
        let saved: GuildConfig | undefined;
        await c.open(
            confirm({
                name: "tempvc.flags-confirm",
                title: `${label} this flag?`,
                body: [title(key), enable ? FLAGS[key].on : FLAGS[key].off],
                color: enable ? GREEN : RED,
                confirmLabel: label,
                confirmStyle: enable ? ButtonStyle.Success : ButtonStyle.Danger,
                onConfirm: async () => {
                    saved = await deps.save({ flags: { ...c.state.config.flags, [key]: enable } });
                    return EmbedFormatter.success("Saved.");
                },
            }),
            undefined,
        );
        if (saved) c.state.config = saved;
    };

    return defineView<FlagsState, GuildConfig, GuildConfig>({
        name: "tempvc.flags",
        initial: (config) => ({ config, page: 0, screen: "list", lacking: deps.lacks(config.owner_perms) }),
        render: (state, kit) => (state.screen === "list" ? listScreen(state, kit, opts.back) : ownerPermsScreen(state, kit)),
        on: {
            ...paginationHandlers<FlagsState, GuildConfig>({ pages: PAGES }),
            ...Object.fromEntries(FLAG_KEYS.map((key) => [`toggle:${key}`, toggle(key)])),
            "open:OWNER_PERMS": (c) => {
                c.state.screen = "ownerPerms";
            },
            perms: async (c) => {
                const perms = CHOICES.filter((perm) => c.values.includes(perm));
                // What is already given stays as it is, so they can still take others away.
                await mustHold(perms.filter((perm) => !c.state.config.owner_perms.includes(perm)));
                c.state.config = await deps.save({ owner_perms: perms });
                c.state.lacking = deps.lacks(perms);
            },
            close: (c) => c.done(c.state.config),
            back: (c) => {
                if (c.state.screen === "list") return c.done(c.state.config);
                c.state.screen = "list";
            },
        },
    });
}
