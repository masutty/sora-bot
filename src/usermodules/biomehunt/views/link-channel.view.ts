import { ButtonStyle, ContainerBuilder, type Guild, MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineView, type HandlerContext, type RenderKit, type ViewDefinition } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import {
    type CurrentWebhook,
    currentWebhook,
    defaultLinkDeps,
    type LinkRequest,
    type LinkResult,
    type LinkWebhook,
    linkChannel,
} from "../services/channel-link.service";
import { macroChannelsByMember, type ScannedChannel, scanChannel } from "../services/channel-scan.service";
import { BiomeHuntError } from "../types";
import {
    accessWarning,
    BLURPLE,
    failureText,
    GREEN,
    KEEP_OTHER_BOT_ONE,
    type MoveChoice,
    moveButtonStyle,
    moveHandlers,
    moveScreen,
    moveWebhook,
    newMove,
    oldChannelWarning,
    showWebhooks,
    webhookSelect,
    YELLOW,
} from "./channel-link.screens";

export interface LinkChannelDeps {
    scan(channelId: string): Promise<ScannedChannel>;
    /** The member's macro channel now, or null. */
    currentChannel(memberId: string): Promise<string | null>;
    currentWebhook(memberId: string): Promise<CurrentWebhook>;
    link(request: LinkRequest): Promise<LinkResult>;
}

export interface LinkChannelInput {
    channelId: string;
    memberId: string;
    /** Keep the webhook in use, or make a new one. `null`, the default: new, except when moving a member who has one of ours. */
    sameWebhook: boolean | null;
    /** The button back to the menu that opened this. */
    back?: string;
}

type Step = "pickWebhook" | "create" | "move" | "done" | "cancelled";

export interface LinkChannelState extends LinkChannelInput {
    step: Step;
    webhooks: ScannedChannel["webhooks"];
    oldChannelId: string | null;
    move: MoveChoice | null;
    result: LinkResult | null;
}

type Ctx = HandlerContext<LinkChannelState, LinkResult | null>;

export function defaultLinkChannelDeps(client: BotClient, guild: Guild, adminId: string): LinkChannelDeps {
    const deps = defaultLinkDeps(client, guild, adminId);
    return {
        scan: async (channelId) => {
            // Before anything about the channel is shown. Linking checks it again.
            const refused = await deps.adminProblem(channelId);
            if (refused) throw new BiomeHuntError(refused);
            return scanChannel(guild, channelId);
        },
        currentChannel: async (memberId) => (await macroChannelsByMember(guild)).get(memberId) ?? null,
        currentWebhook: (memberId) => currentWebhook(guild, memberId),
        link: (request) => linkChannel(request, deps),
    };
}

const WEBHOOK_TEXT: Record<LinkResult["webhook"], string> = {
    same: "The webhook stays the same.",
    sent: "I sent them the new webhook by DM.",
    notSent: "They can get the new webhook with `/webhook`.",
    dmFailed: "I couldn't DM them, but they can get the new webhook with `/webhook`.",
};

function resultScreen(result: LinkResult, kit: RenderKit): ContainerBuilder {
    const warnings = [accessWarning(result), oldChannelWarning(result)].filter((w) => w !== null);
    const text = [
        `✅ <#${result.channelId}> is now <@${result.memberId}>'s macro channel. ${WEBHOOK_TEXT[result.webhook]}`,
        ...(result.foreign ? [KEEP_OTHER_BOT_ONE] : []),
        ...warnings,
    ].join("\n");
    const container = new ContainerBuilder().setAccentColor(GREEN);
    if (!result.url) return container.addTextDisplayComponents((td) => td.setContent(text));
    return container.addSectionComponents((section) =>
        section.addTextDisplayComponents((td) => td.setContent(text)).setButtonAccessory(kit.button("show", (b) => b.setLabel("Show me"))),
    );
}

function render(s: LinkChannelState, kit: RenderKit) {
    const cancel = kit.button("cancel", (b) => b.setLabel("Cancel"));
    const screen = (container: ContainerBuilder, ...buttons: ReturnType<RenderKit["button"]>[]) => ({
        flags: MessageFlags.IsComponentsV2 as const,
        components: buttons.length > 0 ? [container, kit.row(...buttons)] : [container],
        allowedMentions: NO_PINGS,
    });

    if (s.step === "done" && s.result) {
        return screen(resultScreen(s.result, kit), ...(s.back ? [kit.button("back", (b) => b.setLabel(s.back as string))] : []));
    }
    if (s.step === "move" && s.move && s.oldChannelId) {
        const { move } = s;
        return screen(
            moveScreen(kit, { memberId: s.memberId, channelId: s.channelId, oldChannelId: s.oldChannelId, move }),
            kit.button("move", (b) => b.setLabel("Move to here").setStyle(moveButtonStyle(move))),
            cancel,
        );
    }
    if (s.step === "pickWebhook") {
        const container = new ContainerBuilder().setAccentColor(BLURPLE);
        container.addTextDisplayComponents((td) =>
            td.setContent(`### <#${s.channelId}> has ${s.webhooks.length} webhooks\nWhich one does the macro use?`),
        );
        container.addActionRowComponents(webhookSelect(kit, "webhook", s.webhooks, null));
        return screen(container, cancel);
    }
    if (s.step === "create") {
        const container = new ContainerBuilder().setAccentColor(YELLOW);
        container.addTextDisplayComponents((td) =>
            td.setContent(`### Create a webhook in <#${s.channelId}>?\n<@${s.memberId}> needs to paste its link in their macro.`),
        );
        return screen(
            container,
            kit.button("createDm", (b) => b.setLabel("Create and DM them").setStyle(ButtonStyle.Primary)),
            kit.button("createOnly", (b) => b.setLabel("Create, don't DM them")),
            cancel,
        );
    }
    return EmbedFormatter.warn("Action cancelled.");
}

/** Links one channel to one member. Asks only what it can't tell by itself. */
export function linkChannelView(deps: LinkChannelDeps): ViewDefinition<LinkChannelState, LinkResult | null, LinkChannelInput> {
    const link = async (c: Ctx, webhook: LinkWebhook) => {
        const { channelId, memberId, move } = c.state;
        c.state.result = await deps.link({ channelId, memberId, webhook, move: move?.old ?? null });
        c.state.step = "done";
        // Nothing left to click.
        if (!c.state.result.url && !c.state.back) c.done(c.state.result);
    };
    /** From a click: a failure is told and the question stays, so it can be tried again. */
    const linkFromClick = async (c: Ctx, webhook: LinkWebhook) => {
        try {
            await link(c, webhook);
        } catch (err) {
            await c.notify(failureText(err));
        }
    };

    return defineView<LinkChannelState, LinkResult | null, LinkChannelInput>({
        name: "biomehunt.link-channel",
        initial: (input) => ({ ...input, step: "create", webhooks: [], oldChannelId: null, move: null, result: null }),
        start: async (c) => {
            const { state } = c;
            const [channel, oldChannelId] = await Promise.all([deps.scan(state.channelId), deps.currentChannel(state.memberId)]);
            if (channel.linkedTo) {
                throw new BiomeHuntError(
                    channel.linkedTo === state.memberId
                        ? `<#${state.channelId}> is already <@${state.memberId}>'s macro channel.`
                        : `<#${state.channelId}> is already <@${channel.linkedTo}>'s macro channel.`,
                );
            }
            if (channel.missing.length > 0) {
                throw new BiomeHuntError(`I need ${channel.missing.map((p) => `**${p}**`).join(" and ")} in <#${state.channelId}>.`);
            }
            if (oldChannelId) {
                state.oldChannelId = oldChannelId;
                state.move = newMove(state.sameWebhook, await deps.currentWebhook(state.memberId));
                state.step = "move";
                return;
            }
            if (!state.sameWebhook || channel.webhooks.length === 0) return;
            const webhook = channel.webhooks.find((w) => w.id === channel.webhookId);
            if (webhook) {
                await link(c, { use: "existing", id: webhook.id, url: webhook.url });
                return;
            }
            state.webhooks = channel.webhooks;
            state.step = "pickWebhook";
        },
        render,
        on: {
            ...(moveHandlers<LinkChannelState>((s) => s.move) as Record<string, (c: Ctx) => void>),
            move: async (c) => {
                if (c.state.move) await linkFromClick(c, moveWebhook(c.state.move));
            },
            webhook: async (c) => {
                const webhook = c.state.webhooks.find((w) => w.id === c.values[0]);
                if (webhook) await linkFromClick(c, { use: "existing", id: webhook.id, url: webhook.url });
            },
            createDm: (c) => linkFromClick(c, { use: "new", dm: true }),
            createOnly: (c) => linkFromClick(c, { use: "new", dm: false }),
            show: async (c) => {
                if (c.state.result) await showWebhooks(c, [c.state.result]);
            },
            cancel: (c) => {
                c.state.step = "cancelled";
                c.done(null);
            },
            back: (c) => c.done(c.state.result),
        },
    });
}
