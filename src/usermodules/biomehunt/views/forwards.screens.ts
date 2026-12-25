import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    MessageFlags,
    SeparatorSpacingSize,
} from "discord.js";
import { paginationRow, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import {
    ALL_BIOME_CATEGORIES,
    formatBiomeName,
    getAllBiomes,
    getBiomeColor,
    getBiomeIconUrl,
    getBiomeMeta,
} from "../constants/biomes.constants";
import { getEnabledMerchants, isMerchantTarget, merchantTarget } from "../constants/merchants.constants";
import { settings } from "../settings";
import { type BiomeCategory, NetworkStatus } from "../types";
import type { ForwardMode, ForwardsState } from "./forwards.view";

export const FORWARDS_PER_PAGE = 5;

/** Tabs in display order; the admin category is never listed. */
const TAB_ORDER: BiomeCategory[] = ["weather", "biome", "event", "rare"];
/** A biome category, or the merchants. */
export type ForwardTab = BiomeCategory | "merchant";

export const FORWARD_TABS: Array<{ key: ForwardTab; label: string }> = [
    ...TAB_ORDER.filter((key) => key !== "admin" && ALL_BIOME_CATEGORIES.includes(key)).map((key) => ({
        key: key as ForwardTab,
        label: { weather: "Weather", biome: "Biomes", event: "Events", rare: "Rare" }[key as string] ?? key,
    })),
    { key: "merchant", label: "Merchants" },
];

/** What the tab's biomes are called in a sentence ("Apply to all 4 rare biomes?"). */
export const TAB_NOUN: Partial<Record<ForwardTab, string>> = {
    merchant: "merchants",
    weather: "weather biomes",
    biome: "biomes",
    event: "event biomes",
    rare: "rare biomes",
};

export const NETWORK_NOTE = "The Network needs a forward for every rare biome.";

/** What a tab forwards: the enabled biomes of a category, or the enabled merchants, in registry order. */
export function tabBiomes(tab: ForwardTab): string[] {
    if (tab === "merchant") return getEnabledMerchants().map((m) => merchantTarget(m.key));
    return getAllBiomes()
        .filter((b) => b.enabled && b.category === tab)
        .map((b) => b.key);
}

export const forwardPages = (tab: ForwardTab) => Math.max(1, Math.ceil(tabBiomes(tab).length / FORWARDS_PER_PAGE));

/** Whether the Network notes show: only for a server that is in the Network or asking to join. */
export const showNetworkNotes = (s: ForwardsState) => s.network === NetworkStatus.PENDING || s.network === NetworkStatus.MEMBER;

export const isRare = (biome: string) => getBiomeMeta(biome)?.category === "rare";

/** Rare biomes and merchants can also have a delayed forward. */
export const hasDelay = (biome: string) => isRare(biome) || isMerchantTarget(biome);
export const tabHasDelay = (tab: ForwardTab) => tab === "rare" || tab === "merchant";

/** The delay that "Set for all" and a new delayed forward start with. */
export const DEFAULT_DELAY_S = settings.delayedForward.delayChoicesS.includes(30) ? 30 : settings.delayedForward.delayChoicesS[0];

type Parts = Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>>;

function newContainer(color = 0x5865f2): { container: ContainerBuilder; divider: () => void } {
    const container = new ContainerBuilder().setAccentColor(color);
    return {
        container,
        divider: () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small)),
    };
}

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);

const target = (channelId: string, roleId: string | null) => `<#${channelId}>${roleId ? ` <@&${roleId}>` : ""}`;

const cantPost = (s: ForwardsState, channelId: string) => s.blocked.includes(channelId);

export const FORWARD_MODES: Array<{ key: ForwardMode; label: string }> = [
    { key: "instant", label: "Instant" },
    { key: "delayed", label: "Delayed" },
];

/** The tabs of a mode: only rare biomes and merchants can be delayed. */
export const modeTabs = (mode: ForwardMode) => FORWARD_TABS.filter((t) => mode === "instant" || tabHasDelay(t.key));

/** The open mode's forward of a biome. */
export const currentForward = (s: ForwardsState, biome: string) => (s.mode === "delayed" ? s.delayed[biome] : s.forwards[biome]);

/** One biome's lines on the list, for the open mode only. */
function rowLines(s: ForwardsState, biome: string): string {
    const forward = currentForward(s, biome);
    if (!forward) {
        const network = s.mode === "instant" && showNetworkNotes(s) && isRare(biome);
        return network ? `⚠️ Not posted\n-# ${NETWORK_NOTE}` : "-# Not posted";
    }
    if (cantPost(s, forward.channel_id)) return `⚠️ Can't post in <#${forward.channel_id}>\n-# The bot lost access to this channel.`;
    const line = target(forward.channel_id, forward.role_id);
    return s.mode === "delayed" ? `${line}\nAfter ${s.delayed[biome].delay_s} seconds` : line;
}

/** A row of buttons where the open one is blue. */
function choiceRow<K extends string>(
    kit: RenderKit,
    prefix: string,
    options: Array<{ key: K; label: string }>,
    open: K,
): ActionRowBuilder<ButtonBuilder> {
    return row(
        ...options.map((o) =>
            kit.button(`${prefix}:${o.key}`, (b) =>
                b.setLabel(o.label).setStyle(o.key === open ? ButtonStyle.Primary : ButtonStyle.Secondary),
            ),
        ),
    );
}

const MODE_TITLES: Record<ForwardMode, string> = {
    instant: "**Instant posts**\nPosted the moment it's found.",
    delayed: "**Delayed posts**\nA second post, some seconds after the find.",
};

/** With the mode row and the page row this is at Discord's 40-component limit: a new row needs another one gone. */
function listScreen(s: ForwardsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) => td.setContent(MODE_TITLES[s.mode]));
    divider();
    const biomes = tabBiomes(s.tab);
    if (biomes.length === 0) container.addTextDisplayComponents((td) => td.setContent("Nothing to post here."));
    biomes.slice(s.page * FORWARDS_PER_PAGE, (s.page + 1) * FORWARDS_PER_PAGE).forEach((biome, slot, shown) => {
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(`**${formatBiomeName(biome)}**\n${rowLines(s, biome)}`))
                .setButtonAccessory(kit.button(`edit:${slot}`, (b) => b.setLabel(currentForward(s, biome) ? "Edit" : "Set up"))),
        );
        if (slot < shown.length - 1) divider();
    });
    const parts: Parts = s.setup ? [] : [choiceRow(kit, "mode", FORWARD_MODES, s.mode)];
    parts.push(container, choiceRow(kit, "tab", modeTabs(s.mode), s.tab));
    if (forwardPages(s.tab) > 1) parts.push(paginationRow(kit, s.page, forwardPages(s.tab)));
    parts.push(
        row(
            kit.button("all", (b) => b.setLabel("Set for all")),
            kit.button("close", (b) => (s.setup ? b.setLabel("Back to setup").setStyle(ButtonStyle.Primary) : b.setLabel("Close"))),
        ),
    );
    return parts;
}

const delayOptions = (current: number | null) =>
    settings.delayedForward.delayChoicesS.map((n) => ({ label: `After ${n} seconds`, value: String(n), default: n === current }));

function editorScreen(s: ForwardsState, kit: RenderKit): Parts {
    const biome = s.biome;
    if (!biome) return listScreen(s, kit);
    const delayed = s.mode === "delayed";
    const forward = currentForward(s, biome);
    const { container, divider } = newContainer(getBiomeColor(biome));

    const heading = `## ${formatBiomeName(biome)}\n${delayed ? "Delayed post" : "Instant post"}`;
    const iconUrl = getBiomeIconUrl(biome);
    if (iconUrl) {
        container.addSectionComponents((section) =>
            section.addTextDisplayComponents((td) => td.setContent(heading)).setThumbnailAccessory((t) => t.setURL(iconUrl)),
        );
    } else {
        container.addTextDisplayComponents((td) => td.setContent(heading));
    }
    divider();

    const label = (text: string) => container.addTextDisplayComponents((td) => td.setContent(`**${text}**`));
    label("Channel");
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("channel", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder("Pick a channel");
                return forward ? c.setDefaultChannels(forward.channel_id) : c;
            }),
        ),
    );
    if (delayed) {
        label("Delay");
        container.addActionRowComponents(
            kit.row(
                kit.stringSelect("delay", (m) =>
                    m.setPlaceholder("Pick a delay").addOptions(delayOptions(s.delayed[biome]?.delay_s ?? null)),
                ),
            ),
        );
    }
    label("Ping");
    container.addActionRowComponents(
        kit.row(
            kit.roleSelect("role", (r) => {
                r.setMinValues(0).setMaxValues(1).setPlaceholder("No ping");
                return forward?.role_id ? r.setDefaultRoles(forward.role_id) : r;
            }),
        ),
    );

    return [
        container,
        row(
            kit.button("test", (b) => b.setLabel("Send a test").setDisabled(!forward)),
            kit.button("stop", (b) =>
                b
                    .setLabel(delayed ? "Stop delayed post" : "Stop posting")
                    .setStyle(ButtonStyle.Danger)
                    .setDisabled(!forward),
            ),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function allScreen(s: ForwardsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    const delayed = s.mode === "delayed";
    const count = tabBiomes(s.tab).length;
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `## Set for all ${TAB_NOUN[s.tab] ?? "biomes"}\n${
                delayed ? `Delayed posts for all ${count}.` : `Instant posts for all ${count}. Pings stay as they are.`
            }`,
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("allChannel", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder("Pick a channel");
                return s.all.channelId ? c.setDefaultChannels(s.all.channelId) : c;
            }),
        ),
    );
    if (delayed) {
        container.addActionRowComponents(
            kit.row(kit.stringSelect("allDelay", (m) => m.setPlaceholder("Pick a delay").addOptions(delayOptions(s.all.delayS)))),
        );
        divider();
        const same = s.all.samePings;
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent("**Same pings as Instant**\nOff keeps the current delayed pings."))
                .setButtonAccessory(
                    kit.button("allSame", (b) =>
                        b.setLabel(same ? "Turn off" : "Turn on").setStyle(same ? ButtonStyle.Danger : ButtonStyle.Success),
                    ),
                ),
        );
    }
    return [
        container,
        row(
            kit.button("apply", (b) => b.setLabel("Apply").setStyle(ButtonStyle.Primary)),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

const SCREENS = { list: listScreen, editor: editorScreen, all: allScreen } as const;

export function renderForwards(s: ForwardsState, kit: RenderKit): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
