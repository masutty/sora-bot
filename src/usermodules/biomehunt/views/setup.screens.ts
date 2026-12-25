import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    MessageFlags,
    SeparatorSpacingSize,
} from "discord.js";
import type { RenderKit, ViewRender } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { formatBiomeName } from "../constants/biomes.constants";
import { emptyGroups, type FindGroup, type FindGroupKey, groupStatus } from "../services/setup-finds.service";
import { tabBiomes } from "./forwards.screens";
import type { SetupState } from "./setup.view";

const BLURPLE = 0x5865f2;
const GREEN = 0x3ba55d;

type Parts = Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>>;

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);

const joinNames = (targets: string[]) => {
    const names = targets.map(formatBiomeName);
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
};

const GROUP_LABELS: Record<FindGroupKey, string> = { rare: "Rare biomes", merchant: "Merchants", rest: "Everything else" };

/** The groups with something to post, from the biomes and merchants that exist now. */
export function findGroups(): FindGroup[] {
    const groups: FindGroup[] = [
        { key: "rare", targets: tabBiomes("rare") },
        { key: "merchant", targets: tabBiomes("merchant") },
        { key: "rest", targets: [...tabBiomes("weather"), ...tabBiomes("biome"), ...tabBiomes("event")] },
    ];
    return groups.filter((g) => g.targets.length > 0);
}

function newContainer(color = BLURPLE): { container: ContainerBuilder; divider: () => void; text: (content: string) => void } {
    const container = new ContainerBuilder().setAccentColor(color);
    return {
        container,
        divider: () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small)),
        text: (content) => container.addTextDisplayComponents((td) => td.setContent(content)),
    };
}

function step(n: number) {
    const parts = newContainer();
    parts.text(`**Setup** ${n} of 3`);
    parts.divider();
    return parts;
}

function macroScreen(s: SetupState, kit: RenderKit): Parts {
    const { container, text } = step(1);
    text("## Macro channels\nEach member who runs `/bh setup` gets a channel in this category.");
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("categories", (c) => {
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(0).setMaxValues(25).setPlaceholder("Pick categories");
                return s.categoryIds.length > 0 ? c.setDefaultChannels(...s.categoryIds.slice(0, 25)) : c;
            }),
        ),
    );
    return [
        container,
        row(
            kit.button("next", (b) =>
                b
                    .setLabel("Next")
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(s.categoryIds.length === 0),
            ),
            kit.button("create", (b) => b.setLabel("Create one for me").setDisabled(s.created)),
            kit.button("cancel", (b) => b.setLabel("Cancel")),
        ),
    ];
}

function findsScreen(s: SetupState, kit: RenderKit): Parts {
    const { container, divider, text } = step(2);
    text("## Finds\nPick where finds get posted.");
    for (const group of findGroups()) {
        const status = groupStatus(group, s.forwards, s.customized);
        text(`**${GROUP_LABELS[group.key]}**\n${group.key === "rest" ? "Weather, biomes and events" : joinNames(group.targets)}`);
        const placeholder = { none: "Not posted", one: "Not posted", several: "Several channels", some: "Only some are posted" }[
            status.kind
        ];
        const shown = s.picks[group.key] ?? (status.kind === "one" ? status.channelId : null);
        container.addActionRowComponents(
            kit.row(
                kit.channelSelect(`group:${group.key}`, (c) => {
                    c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                        // A stored channel can't be cleared here: that would read as stopping it, which only Forwarding does.
                        .setMinValues(status.kind === "one" ? 1 : 0)
                        .setMaxValues(1)
                        .setPlaceholder(placeholder);
                    return shown ? c.setDefaultChannels(shown) : c;
                }),
            ),
        );
        divider();
    }
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) => td.setContent("**Want more control?**\nPick a channel and a ping for each one."))
            .setButtonAccessory(kit.button("customize", (b) => b.setLabel("Customize"))),
    );
    const nothing = s.forwards.length === 0 && Object.keys(s.picks).length === 0;
    return [
        container,
        row(
            kit.button("next", (b) => b.setLabel("Next").setStyle(ButtonStyle.Primary).setDisabled(nothing)),
            kit.button("create", (b) =>
                b.setLabel("Create them for me").setDisabled(emptyGroups(findGroups(), s.picks, s.forwards, s.customized).length === 0),
            ),
            kit.button("skip", (b) => b.setLabel("Skip")),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function logScreen(s: SetupState, kit: RenderKit): Parts {
    const { container, text } = step(3);
    text("## Log channel\nProblems and fake finds are reported here. Pick one only staff can see.");
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("log", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setPlaceholder("Pick a channel");
                return s.logChannelId ? c.setDefaultChannels(s.logChannelId) : c;
            }),
        ),
    );
    return [
        container,
        row(
            kit.button("next", (b) => b.setLabel("Finish").setStyle(ButtonStyle.Primary).setDisabled(!s.logChannelId)),
            kit.button("create", (b) => b.setLabel("Create one for me").setDisabled(s.logChannelId !== null)),
            kit.button("skip", (b) => b.setLabel("Skip")),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function doneScreen(s: SetupState, kit: RenderKit): Parts {
    const { container, divider, text } = newContainer(GREEN);
    /** `✅ name channels`, or a warning when nothing is set or the bot can't post there. */
    const line = (name: string, channelIds: string[], checkPosting = true) => {
        const blocked = checkPosting ? channelIds.filter((id) => s.blocked.includes(id)) : [];
        if (channelIds.length === 0) return `⚠️ **${name}** not set`;
        if (blocked.length > 0) return `⚠️ **${name}** I can't post in ${blocked.map((id) => `<#${id}>`).join(" ")}`;
        return `✅ **${name}** ${channelIds.map((id) => `<#${id}>`).join(" ")}`;
    };
    const channelsOf = (targets: string[]) => [...new Set(s.forwards.filter((f) => targets.includes(f.biome)).map((f) => f.channel_id))];
    text("## Setup is done\nMembers can now run `/bh setup`.");
    divider();
    text(
        [
            line("Macro channels", s.categoryIds, false),
            ...findGroups().map((g) => line(GROUP_LABELS[g.key], channelsOf(g.targets))),
            line("Log channel", s.savedLogChannelId ? [s.savedLogChannelId] : []),
        ].join("\n"),
    );
    divider();
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) =>
                td.setContent("**Roles**\nChoose your staff, and roles for active, idle and inactive members."),
            )
            .setButtonAccessory(kit.button("roles", (b) => b.setLabel("Set up"))),
    );
    return [
        container,
        row(
            kit.button("test", (b) => b.setLabel("Send a test find").setDisabled(s.forwards.length === 0)),
            kit.button("guide", (b) => b.setLabel(s.fromGuide ? "Back to guide" : "Open the guide").setStyle(ButtonStyle.Primary)),
            ...(s.fromGuide ? [] : [kit.button("close", (b) => b.setLabel("Close"))]),
        ),
    ];
}

const SCREENS = { macro: macroScreen, finds: findsScreen, log: logScreen, done: doneScreen } as const;

export function renderSetup(s: SetupState, kit: RenderKit): ViewRender {
    if (s.screen === "cancelled") return EmbedFormatter.info("Setup cancelled.");
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
