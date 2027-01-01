import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MessageFlags,
    SeparatorSpacingSize,
    type UserSelectMenuBuilder,
} from "discord.js";
import { defineView, type HandlerContext, type RenderKit, type ViewDefinition, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import type { StaffLevel } from "../types";

export type GuideTab = "start" | "mod" | "fix";
/** The menus the guide's buttons open. */
export const GUIDE_MENUS = ["setup", "forwarding", "settings", "flags", "review", "quotasToday"] as const;
export type GuideMenu = (typeof GUIDE_MENUS)[number];

export type GuideContext = HandlerContext<GuideState, void>;

export interface GuideDeps {
    /** Opens a menu on the guide's message; resolves when the admin comes back. */
    openMenu(menu: GuideMenu, c: GuideContext): Promise<void>;
    /** Opens a member's panel the same way, or says they aren't in the server. */
    openMember(discordUserId: string, c: GuideContext): Promise<void>;
}

export interface GuideInput {
    /** A moderator only gets the Moderators and Troubleshooting tabs, without the buttons to admin menus. */
    level: StaffLevel;
    /** Opened from Settings: closing it, or its Settings button, goes back there. */
    fromSettings?: boolean;
}

export interface GuideState extends GuideInput {
    tab: GuideTab;
    /** The Members picker, under Moderators. */
    pickingMember: boolean;
    /** The picked problem's index in PROBLEMS. */
    problem: number | null;
}

interface Entry {
    text: string;
    menu?: GuideMenu;
    /** The button's label. Default "Open". */
    label?: string;
}

const TABS: Array<{ key: GuideTab; label: string }> = [
    { key: "start", label: "Getting started" },
    { key: "mod", label: "Moderators" },
    { key: "fix", label: "Troubleshooting" },
];

/** The menus a moderator may open. */
export const MODERATOR_MENUS: GuideMenu[] = ["review", "quotasToday"];

const tabsFor = (level: StaffLevel) => (level === "admin" ? TABS : TABS.filter((t) => t.key === "mod" || t.key === "fix"));

// Escaped: Discord reads a plain "1." as a list, and leaves a gap below it.
const START: Entry[] = [
    { text: "**1\\. Run the setup**\nPick the macro, find and log channels.", menu: "setup", label: "Setup" },
    { text: "**2\\. Test a forward**\nOpen a biome and press Send a test.", menu: "forwarding", label: "Forwarding" },
    { text: "**3\\. Bring in a member**\nThey run `/bh setup` and get a channel, plus its webhook by DM." },
    { text: "**4\\. Connect their macro**\nThey paste the webhook into the macro. `/webhook` shows it again." },
    { text: "**5\\. Set up the rest**\nStaff, quotas, the shop and optional features.", menu: "settings", label: "Settings" },
];

const MOD: Entry[] = [
    { text: "**Review rare finds**\nTies, close votes, and finders with an earlier fake.", menu: "review" },
    { text: "**Quotas**\nWho hit each quota, and who is below the weekly minimum.", menu: "quotasToday" },
];

/** `checks` are things to look at, `steps` are what to do, in order. */
type Problem = { title: string; menu?: GuideMenu; label?: string } & ({ checks: string[] } | { steps: string[] });

export const PROBLEMS: Problem[] = [
    {
        title: "A macro isn't being read",
        checks: [
            "Their macro uses the webhook from `/webhook`.",
            "Biome notifications are on in the macro.",
            "The bot supports their macro. With Macro problem warnings on in Flags, it tells them in their macro channel when it doesn't.",
        ],
        menu: "flags",
        label: "Flags",
    },
    {
        title: "A find wasn't posted",
        checks: [
            "The biome has a channel in Forwarding.",
            "Send a test reaches that channel.",
            "The bot can view the channel and send messages in it.",
        ],
        menu: "forwarding",
        label: "Forwarding",
    },
    {
        title: "A role wasn't given",
        checks: [
            "The bot has Manage Roles.",
            "The bot's highest role is above the role it gives.",
            "The log channel says which role failed.",
        ],
        menu: "settings",
        label: "Settings",
    },
    {
        title: "A webhook leaked",
        steps: [
            "Ask the member to run `/webhook` and press Regenerate. The old webhook stops working.",
            "The member pastes the new webhook into their macro.",
            "If they can't regenerate it, an administrator opens Members, picks them, then Manage and Recreate channel. This replaces the channel and its webhook.",
        ],
    },
    {
        title: "A macro channel is gone",
        steps: [
            "If auto-delete removed it for inactivity, the member runs `/bh setup` again. The time is in Settings.",
            "If someone deleted it by hand, an administrator opens Members, picks them, then Manage and Recreate channel.",
        ],
        menu: "settings",
        label: "Settings",
    },
];

type Parts = Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>>;

function newContainer(title: string): { container: ContainerBuilder; divider: () => void } {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    container.addTextDisplayComponents((td) => td.setContent(`## ${title}`));
    return {
        container,
        divider: () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small)),
    };
}

function addSection(container: ContainerBuilder, text: string, button: ButtonBuilder): void {
    container.addSectionComponents((section) => section.addTextDisplayComponents((td) => td.setContent(text)).setButtonAccessory(button));
}

function entriesContainer(title: string, entries: Entry[], kit: RenderKit) {
    const parts = newContainer(title);
    entries.forEach((e, i) => {
        if (i > 0) parts.divider();
        const { menu } = e;
        if (menu)
            addSection(
                parts.container,
                e.text,
                kit.button(`menu:${menu}`, (b) => b.setLabel(e.label ?? "Open")),
            );
        else parts.container.addTextDisplayComponents((td) => td.setContent(e.text));
    });
    return parts;
}

function troubleshooting(s: GuideState, kit: RenderKit): ContainerBuilder {
    const { container, divider } = newContainer("Troubleshooting");
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("problem", (m) =>
                m
                    .setPlaceholder("What went wrong?")
                    .addOptions(PROBLEMS.map((p, i) => ({ label: p.title, value: String(i), default: i === s.problem }))),
            ),
        ),
    );
    const problem = s.problem === null ? undefined : PROBLEMS[s.problem];
    if (!problem) return container;
    divider();
    const [heading, lines] = "steps" in problem ? ["What to do", problem.steps] : ["Check these", problem.checks];
    container.addTextDisplayComponents((td) => td.setContent(`**${heading}**\n${lines.map((text, i) => `${i + 1}. ${text}`).join("\n")}`));
    const { menu, label } = problem;
    if (menu && s.level === "admin") {
        container.addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().addComponents(kit.button(`menu:${menu}`, (b) => b.setLabel(label ?? "Open"))),
        );
    }
    return container;
}

function membersScreen(kit: RenderKit): Parts {
    const { container } = newContainer("Members");
    container.addActionRowComponents(
        new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(kit.userSelect("member", (u) => u.setPlaceholder("Pick a member"))),
    );
    return [container, new ActionRowBuilder<ButtonBuilder>().addComponents(kit.button("back", (b) => b.setLabel("Back")))];
}

function tabContainer(s: GuideState, kit: RenderKit): ContainerBuilder {
    if (s.tab === "start") return entriesContainer("Getting started", START, kit).container;
    if (s.tab === "fix") return troubleshooting(s, kit);
    const { container, divider } = entriesContainer("Moderators", MOD, kit);
    divider();
    addSection(
        container,
        "**Members**\nSee someone's sessions and fake finds, or pause them.",
        kit.button("members", (b) => b.setLabel("Open")),
    );
    return container;
}

function render(s: GuideState, kit: RenderKit): ViewRender {
    const components: Parts = s.pickingMember
        ? membersScreen(kit)
        : [
              tabContainer(s, kit),
              new ActionRowBuilder<ButtonBuilder>().addComponents(
                  ...tabsFor(s.level).map((t) =>
                      kit.button(`tab:${t.key}`, (b) =>
                          b.setLabel(t.label).setStyle(t.key === s.tab ? ButtonStyle.Primary : ButtonStyle.Secondary),
                      ),
                  ),
                  kit.button("close", (b) => b.setLabel(s.fromSettings ? "Back to settings" : "Close")),
              ),
          ];
    return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: NO_PINGS };
}

/** `/admin guide`: the first steps, a moderator's work and troubleshooting. What the server has set is in Settings. */
export function guideView(deps: GuideDeps): ViewDefinition<GuideState, void, GuideInput> {
    return defineView<GuideState, void, GuideInput>({
        name: "biomehunt.guide",
        initial: ({ level, fromSettings }) => ({
            level,
            fromSettings,
            tab: level === "admin" ? "start" : "mod",
            pickingMember: false,
            problem: null,
        }),
        render,
        on: {
            ...Object.fromEntries(
                TABS.map((t) => [
                    `tab:${t.key}`,
                    (c: GuideContext) => {
                        c.state.tab = t.key;
                    },
                ]),
            ),
            ...Object.fromEntries(
                GUIDE_MENUS.map((menu) => [
                    `menu:${menu}`,
                    (c: GuideContext) => (menu === "settings" && c.state.fromSettings ? c.done() : deps.openMenu(menu, c)),
                ]),
            ),
            problem: (c) => {
                c.state.problem = Number(c.values[0]);
            },
            members: (c) => {
                c.state.pickingMember = true;
            },
            member: async (c) => {
                if (c.values[0]) await deps.openMember(c.values[0], c);
            },
            back: (c) => {
                c.state.pickingMember = false;
            },
            close: (c) => c.done(),
        },
    });
}

/**
 * `view` with a button back to the menu that opened it under every screen, for menus that have no way out of their own
 * (as a command's root they just expire).
 */
export function withBack<S, R, I>(view: ViewDefinition<S, R, I>, label: string): ViewDefinition<S, R | undefined, I> {
    const base = view as unknown as ViewDefinition<S, R | undefined, I>;
    return {
        ...base,
        render: (state, kit) => {
            const screen = base.render(state, kit);
            const back = new ActionRowBuilder<ButtonBuilder>().addComponents(kit.button("toOpener", (b) => b.setLabel(label)));
            return { ...screen, components: [...(screen.components ?? []), back] };
        },
        on: { ...base.on, toOpener: (c) => c.done(undefined) },
    };
}

/** `view` with its own Close button labelled for where it leads, for menus opened from another one. */
export function closeAs<S, R, I>(view: ViewDefinition<S, R, I>, label: string): ViewDefinition<S, R, I> {
    return {
        ...view,
        render: (state, kit) =>
            view.render(state, {
                ...kit,
                button: (key, build) => kit.button(key, (b) => (key === "close" ? (build?.(b) ?? b).setLabel(label) : (build?.(b) ?? b))),
            }),
    };
}
