import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    MessageFlags,
    SeparatorSpacingSize,
    TextDisplayBuilder,
} from "discord.js";
import type { RenderKit, ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import type { ChannelProblem } from "../services/channel.service";
import { VARIABLES } from "../services/template.service";
import { settings } from "../settings";
import { KINDS, type Kind, type MessageConfig, type Person, type ServerInfo } from "../types";
import { buildMessage } from "./message.view";
import type { WelcomeState } from "./welcome.view";

const BLURPLE = 0x5865f2;
const GREEN = 0x248046;
const YELLOW = 0xf0b232;

export interface ScreenDeps {
    channelProblem(channelId: string, style: MessageConfig["style"]): ChannelProblem;
    sample(): { person: Person; server: ServerInfo };
}

export const TITLES: Record<Kind, string> = { welcome: "Welcome", goodbye: "Goodbye" };

const STYLE_NAMES = { plain: "plain text", container: "a container" } as const;

export const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

function statusLine({ enabled, channelId, style }: MessageConfig): string {
    if (enabled && channelId) return `On, posting in <#${channelId}> as ${STYLE_NAMES[style]}.`;
    if (channelId) return `Off. It is set to post in <#${channelId}> as ${STYLE_NAMES[style]}.`;
    return `Off. It will post as ${STYLE_NAMES[style]} once it has a channel.`;
}

function problemLine(problem: ChannelProblem): string {
    if (!problem) return "";
    if (problem.type === "gone") return "\n⚠️ That channel no longer exists, so pick another one.";
    return `\n⚠️ I'm missing ${problem.names} in that channel.`;
}

const problemOf = (config: MessageConfig, deps: ScreenDeps) =>
    config.channelId ? deps.channelProblem(config.channelId, config.style) : null;

function newContainer(color: number) {
    const container = new ContainerBuilder().setAccentColor(color);
    return {
        container,
        text: (content: string) => container.addTextDisplayComponents((td) => td.setContent(content)),
        divider: () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small)),
        /** One line: bold title, the value under it, and a button beside it. */
        setting: (title: string, value: string, button: ButtonBuilder) =>
            container.addSectionComponents((section) =>
                section.addTextDisplayComponents((td) => td.setContent(`**${title}**\n${value}`)).setButtonAccessory(button),
            ),
    };
}

function overview(s: WelcomeState, kit: RenderKit, deps: ScreenDeps): ViewRender["components"] {
    const problems = KINDS.map((kind) => problemOf(s.configs[kind], deps));
    const enabled = KINDS.filter((kind) => s.configs[kind].enabled);
    const warns = KINDS.some((kind, i) => s.configs[kind].enabled && problems[i]);
    const { container, text, divider, setting } = newContainer(warns ? YELLOW : enabled.length > 0 ? GREEN : BLURPLE);

    text("## Welcome and goodbye\nI post a message when someone joins or leaves the server.");
    KINDS.forEach((kind, i) => {
        divider();
        setting(
            TITLES[kind],
            `${statusLine(s.configs[kind])}${problemLine(problems[i] ?? null)}`,
            kit.button(`edit:${kind}`, (b) => b.setLabel("Edit")),
        );
    });

    return [container, new ActionRowBuilder<ButtonBuilder>().addComponents(kit.button("close", (b) => b.setLabel("Close")))];
}

function editor(kind: Kind, s: WelcomeState, kit: RenderKit, deps: ScreenDeps): ViewRender["components"] {
    const config = s.configs[kind];
    const problem = problemOf(config, deps);
    const { container, text, divider, setting } = newContainer(config.enabled && problem ? YELLOW : config.enabled ? GREEN : BLURPLE);

    text(`## ${TITLES[kind]} message`);
    setting(
        "Posting",
        kind === "welcome" ? "Sent when someone joins." : "Sent when someone leaves, is kicked or is banned.",
        kit.button("toggle", (b) =>
            b.setLabel(config.enabled ? "Turn off" : "Turn on").setStyle(config.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        ),
    );
    setting(
        "Channel",
        `${config.channelId ? `<#${config.channelId}>` : "Not set"}${problemLine(problem)}`,
        kit.button("create", (b) => b.setLabel("Create channel").setDisabled(Boolean(config.channelId) && problem?.type !== "gone")),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("channel", (select) => {
                select
                    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder("Not set");
                // Discord refuses a default that no longer exists.
                return config.channelId && problem?.type !== "gone" ? select.setDefaultChannels(config.channelId) : select;
            }),
        ),
    );
    setting(
        "Style",
        config.style === "plain" ? "Plain text" : "Container",
        kit.button("style", (b) => b.setLabel(config.style === "plain" ? "Use a container" : "Use plain text")),
    );
    divider();
    setting(
        "Message",
        config.template === null ? "The default text." : "Your own text.",
        kit.button("message", (b) => b.setLabel("Edit")),
    );
    if (config.style === "container") {
        const color = hex(config.accentColor ?? settings.defaultColors[kind]);
        setting(
            "Color and image",
            `\`${color}\`, ${config.imageUrl ? "with an image" : "no image"}.`,
            kit.button("look", (b) => b.setLabel("Edit")),
        );
        setting(
            "Member avatar",
            config.showAvatar ? "Shown beside the text." : "Not shown.",
            kit.button("avatar", (b) => b.setLabel(config.showAvatar ? "Hide" : "Show")),
        );
    }
    divider();
    text(`You can use ${VARIABLES.map((v) => `\`${v}\``).join(" ")} in the message.`);

    const { person, server } = deps.sample();
    const preview = buildMessage(config, person, server, settings.previewLength);
    return [
        container,
        new TextDisplayBuilder().setContent("**Preview**"),
        ...("content" in preview ? [new TextDisplayBuilder().setContent(preview.content)] : preview.components),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            kit.button("test", (b) => b.setLabel("Send a test").setDisabled(!config.channelId || problem?.type === "gone")),
            kit.button("reset", (b) => b.setLabel("Reset to the default text").setDisabled(config.template === null)),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

export function renderWelcome(s: WelcomeState, kit: RenderKit, deps: ScreenDeps): ViewRender {
    const components = s.screen === "overview" ? overview(s, kit, deps) : editor(s.screen, s, kit, deps);
    return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: NO_PINGS };
}
