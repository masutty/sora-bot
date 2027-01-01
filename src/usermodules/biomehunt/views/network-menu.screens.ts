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
import { NO_PINGS, unix } from "@/utils/format";
import { formatBiomeName } from "../constants/biomes.constants";
import { getNetworkBiomes } from "../services/network-eligibility.service";
import { settings } from "../settings";
import { NetworkStatus } from "../types";
import type { NetworkMenuState } from "./network-menu.view";

export type NetworkScreen = "home" | "channel" | "staff" | "pings" | "announce" | "excluded";

const BLURPLE = 0x5865f2;
const YELLOW = 0xf0b232;
const GREEN = 0x248046;
const RED = 0xda373c;

/** Each row takes 3 of Discord's 40 components. */
const EXCLUDED_PER_PAGE = 5;

export const excludedPages = {
    size: EXCLUDED_PER_PAGE,
    count: (s: NetworkMenuState) => Math.max(1, Math.ceil(s.exclusions.length / EXCLUDED_PER_PAGE)),
};

/** Most biomes whose rows and selects fit one message; past that, fewer per page to leave room for the pager. */
const PINGS_FIT = 7;
const PINGS_PER_PAGE = 5;

const pingsPerPage = () => (getNetworkBiomes().length > PINGS_FIT ? PINGS_PER_PAGE : PINGS_FIT);
export const pingPages = () => Math.max(1, Math.ceil(getNetworkBiomes().length / pingsPerPage()));

type Parts = Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const andList = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

function screen(color: number, text: string) {
    const container = new ContainerBuilder().setAccentColor(color);
    const say = (content: string) => {
        container.addTextDisplayComponents((td) => td.setContent(content));
    };
    const divider = () => {
        container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    };
    const line = (content: string, button: ButtonBuilder) => {
        container.addSectionComponents((section) =>
            section.addTextDisplayComponents((td) => td.setContent(content)).setButtonAccessory(button),
        );
    };
    say(text);
    return { container, say, divider, line };
}

const buttons = (...items: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...items);
const backButton = (kit: RenderKit) => kit.button("back", (b) => b.setLabel("Back"));
const createButton = (kit: RenderKit, key: string, label: string, isSet: boolean) =>
    kit.button(key, (b) => b.setLabel(label).setDisabled(isSet));

// --- Overview ---

const UNSET = "Not set";
const channelText = (id: string | null) => (id ? `<#${id}>` : UNSET);
const roleText = (id: string | null) => (id ? `<@&${id}>` : UNSET);

function staffText({ staffChannelId: channel, staffRoleId: role }: NetworkMenuState): string {
    if (channel && role) return `<#${channel}> <@&${role}>`;
    if (channel) return `<#${channel}>, role: ${UNSET}`;
    if (role) return `Channel: ${UNSET}, role: <@&${role}>`;
    return UNSET;
}

const missingText = (missing: string[]) => (missing.length > 0 ? `⚠️ I'm missing ${andList(missing)} in that channel.` : null);
const withWarning = (text: string, missing: string[]) => [text, missingText(missing)].filter(Boolean).join("\n");

/** The five settings. The ones that block joining, or publishing, are marked and say why. */
function addSettings({ line }: ReturnType<typeof screen>, s: NetworkMenuState, kit: RenderKit, markMissing: boolean): void {
    const edit = (key: string) => kit.button(key, (b) => b.setLabel("Edit"));
    const title = (name: string, blocks: boolean) => (blocks ? `**❌ ${name}**` : `**${name}**`);
    const conflict = s.gaps.some((g) => g.kind === "network_channel_conflict");
    const channelBlocks = markMissing && (!s.networkChannelId || conflict);
    const channel = channelText(s.networkChannelId);
    const pings = getNetworkBiomes().filter((b) => s.pings[b]).length;

    const conflictText = channelBlocks && conflict ? " also gets your own forwards. Pick another one." : "";
    line(
        `${title("Network channel", channelBlocks)}\n${withWarning(channel + conflictText, s.missing.networkChannel)}`,
        edit("edit:channel"),
    );
    const staffBlocks = markMissing && s.gaps.some((g) => g.kind === "staff");
    line(`${title("Staff alerts", staffBlocks)}\n${withWarning(staffText(s), s.missing.staffChannel)}`, edit("edit:staff"));
    line(`**Pings**\n${pings > 0 ? `${pings} of ${getNetworkBiomes().length} rare biomes` : "None"}`, edit("edit:pings"));
    line(`**Announcements**\n${roleText(s.announceRoleId)}`, edit("edit:announce"));
    line(`**Invite**\n${s.inviteUrl ? s.inviteUrl.replace("https://", "") : "None"}`, edit("invite"));
}

/** What the settings can't fix: a row each while unmet, one short line once met. */
function addRequirements({ say, line }: ReturnType<typeof screen>, s: NetworkMenuState, kit: RenderKit): void {
    const { minActiveMembers, activeMemberMinSeconds, activeMemberWindowDays } = settings.network;
    const members = plural(minActiveMembers, "active member");
    const met: string[] = [];

    const forwards = s.gaps.find((g) => g.kind === "forwards");
    if (forwards) {
        line(
            `**❌ Forward every rare biome**\nMissing ${andList(forwards.missing.map(formatBiomeName))}.`,
            kit.button("forwarding", (b) => b.setLabel("Forwarding")),
        );
    } else met.push("✅ Every rare biome is forwarded");

    const activity = s.gaps.find((g) => g.kind === "activity");
    if (activity) {
        say(
            `**❌ ${members}**\nYou have ${activity.activeMembers}. Active means ${activeMemberMinSeconds / 3600} hours of macro in the last ${activeMemberWindowDays} days.`,
        );
    } else met.push(`✅ ${members}`);

    if (met.length > 0) say(met.join("\n"));
}

function bannedScreen(kit: RenderKit): Parts {
    const { container } = screen(RED, "## Network\nThis server is banned from the Network.");
    return [container, buttons(kit.button("close", (b) => b.setLabel("Close")))];
}

function homeScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    if (s.banned) return bannedScreen(kit);
    const close = kit.button("close", (b) => b.setLabel("Close"));
    const added = s.forced ? " (added by the bot owner)" : "";
    const unfixed = s.status === NetworkStatus.MEMBER && s.held;
    const { color, intro, action } = {
        [NetworkStatus.NONE]: {
            color: BLURPLE,
            intro: "Share your rare biomes with other servers, and get theirs.",
            action: kit.button("ask", (b) =>
                b
                    .setLabel("Ask to join")
                    .setStyle(ButtonStyle.Primary)
                    .setDisabled(s.gaps.length > 0),
            ),
        },
        [NetworkStatus.PENDING]: {
            color: YELLOW,
            intro: `Your request was sent. The answer will be posted in ${s.staffChannelId ? `<#${s.staffChannelId}>` : "your staff alerts channel"}.`,
            action: kit.button("cancelRequest", (b) => b.setLabel("Cancel request").setStyle(ButtonStyle.Danger)),
        },
        [NetworkStatus.MEMBER]: {
            color: unfixed ? YELLOW : GREEN,
            intro: unfixed
                ? `This server is in the Network${added}, but its biomes aren't shared until this is fixed.`
                : `This server is in the Network${added}.`,
            action: kit.button("leave", (b) => b.setLabel("Leave").setStyle(ButtonStyle.Danger)),
        },
    }[s.status];
    const blocked = s.status === NetworkStatus.NONE || unfixed;

    const view = screen(color, `## Network\n${intro}`);
    view.divider();
    if (blocked) {
        addRequirements(view, s, kit);
        view.divider();
    }
    addSettings(view, s, kit, blocked);
    view.divider();
    view.line(
        `**Excluded members**\n${s.exclusions.length > 0 ? plural(s.exclusions.length, "member") : "None"}`,
        kit.button("edit:excluded", (b) => b.setLabel("Edit")),
    );

    if (s.status === NetworkStatus.MEMBER) {
        const { activeMembers, macroHours7d, macroHours30d } = s.card;
        view.say(
            `**Activity**\n${plural(activeMembers, "active member")} in the last ${settings.network.activeMemberWindowDays} days\n${macroHours7d}h of macro in 7 days, ${macroHours30d}h in 30 days`,
        );
    }
    return [view.container, buttons(action, close)];
}

// --- Edit screens ---

function textChannelSelect(kit: RenderKit, key: string, current: string | null, types = [ChannelType.GuildText]) {
    return kit.row(
        kit.channelSelect(key, (c) => {
            c.setChannelTypes(...types)
                .setMinValues(1)
                .setMaxValues(1)
                .setPlaceholder(UNSET);
            return current ? c.setDefaultChannels(current) : c;
        }),
    );
}

function roleSelect(kit: RenderKit, key: string, current: string | null, min: 0 | 1) {
    return kit.row(
        kit.roleSelect(key, (r) => {
            r.setMinValues(min).setMaxValues(1).setPlaceholder(UNSET);
            return current ? r.setDefaultRoles(current) : r;
        }),
    );
}

function channelScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    const { container, say } = screen(
        BLURPLE,
        "## Network channel\nRare biomes from other servers are posted here. It can't be a channel you already forward to.",
    );
    if (s.gaps.some((g) => g.kind === "network_channel_conflict")) {
        say(`⚠️ <#${s.networkChannelId}> also gets your own forwards. Pick another one.`);
    }
    const warning = missingText(s.missing.networkChannel);
    if (warning) say(warning);
    // The types `/network-admin force` takes.
    const types = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
    container.addActionRowComponents(textChannelSelect(kit, "channel", s.networkChannelId, types));
    return [container, buttons(createButton(kit, "createChannel", "Create channel", s.networkChannelId !== null), backButton(kit))];
}

function staffScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    const { container, say, divider } = screen(
        BLURPLE,
        "## Staff alerts\nWhen the Network votes one of your biomes as fake, this role is pinged in this channel.",
    );
    divider();
    say("**Channel**");
    const warning = missingText(s.missing.staffChannel);
    if (warning) say(warning);
    container.addActionRowComponents(textChannelSelect(kit, "staffChannel", s.staffChannelId));
    say("**Role**");
    container.addActionRowComponents(roleSelect(kit, "staffRole", s.staffRoleId, 1));
    return [
        container,
        buttons(
            createButton(kit, "createStaffChannel", "Create channel", s.staffChannelId !== null),
            createButton(kit, "createStaffRole", "Create role", s.staffRoleId !== null),
            backButton(kit),
        ),
    ];
}

function pingsScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    const { container, say, divider, line } = screen(BLURPLE, "## Pings\nThe role to ping when a biome comes from another server.");
    divider();
    const perPage = pingsPerPage();
    const pages = pingPages();
    const page = Math.min(s.page, pages - 1);
    for (const biome of getNetworkBiomes().slice(page * perPage, (page + 1) * perPage)) {
        const current = s.pings[biome] ?? null;
        const title = `**${formatBiomeName(biome)}**`;
        if (current) say(title);
        else
            line(
                title,
                kit.button(`createPing:${biome}`, (b) => b.setLabel("Create role")),
            );
        container.addActionRowComponents(roleSelect(kit, `ping:${biome}`, current, 0));
    }
    return [container, ...(pages > 1 ? [paginationRow(kit, page, pages)] : []), buttons(backButton(kit))];
}

function announceScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    const { container } = screen(BLURPLE, "## Announcements\nThe role to ping when the bot owner posts an announcement.");
    container.addActionRowComponents(roleSelect(kit, "announceRole", s.announceRoleId, 0));
    return [container, buttons(createButton(kit, "createAnnounceRole", "Create role", s.announceRoleId !== null), backButton(kit))];
}

function excludedScreen(s: NetworkMenuState, kit: RenderKit): Parts {
    const { container, say, divider, line } = screen(
        BLURPLE,
        "## Excluded members\nTheir biomes are posted in this server, but not in the Network.",
    );
    container.addActionRowComponents(
        kit.row(kit.userSelect("exclude", (u) => u.setMinValues(1).setMaxValues(1).setPlaceholder("Exclude a member"))),
    );
    divider();
    const start = s.page * EXCLUDED_PER_PAGE;
    const rows = s.exclusions.slice(start, start + EXCLUDED_PER_PAGE);
    if (rows.length === 0) say("Nobody is excluded.");
    rows.forEach((row, slot) => {
        line(
            `<@${row.discord_user_id}>\nExcluded by <@${row.excluded_by}> <t:${unix(row.created_at)}:R>`,
            kit.button(`include:${slot}`, (b) => b.setLabel("Include")),
        );
    });
    const pages = excludedPages.count(s);
    return [
        container,
        ...(pages > 1 ? [paginationRow(kit, s.page, pages)] : []),
        buttons(
            kit.button("excludeById", (b) => b.setLabel("Exclude by ID")),
            backButton(kit),
        ),
    ];
}

const SCREENS: Record<NetworkScreen, (s: NetworkMenuState, kit: RenderKit) => Parts> = {
    home: homeScreen,
    channel: channelScreen,
    staff: staffScreen,
    pings: pingsScreen,
    announce: announceScreen,
    excluded: excludedScreen,
};

/** The whole message for the screen the state is on. */
export function renderNetworkMenu(s: NetworkMenuState, kit: RenderKit): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
