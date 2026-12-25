import { ButtonStyle, ContainerBuilder } from "discord.js";
import { describeCommandError } from "@/core/command/user-facing-error";
import { addDivider, type HandlerContext, type RenderKit } from "@/define";
import { Logger } from "@/utils/logging";
import type { CurrentWebhook, LinkResult, LinkWebhook, OldChannelAction } from "../services/channel-link.service";
import type { ScannedWebhook } from "../services/channel-scan.service";

const logger = new Logger("biomehunt.views.channel-link");

export const BLURPLE = 0x5865f2;
export const GREEN = 0x248046;
export const YELLOW = 0xf0b232;
export const RED = 0xda373c;

/** How a member who already has a macro channel is moved to another one. */
export interface MoveChoice {
    /** Bring their webhook along, so their macro needs no change. */
    keep: boolean;
    /** The one they have now. */
    current: CurrentWebhook;
    /** Send them the new webhook by DM, when it isn't kept. */
    dm: boolean;
    old: OldChannelAction;
}

/** `keep` null: keep it only when it is ours. */
export const newMove = (keep: boolean | null, current: CurrentWebhook): MoveChoice => ({
    keep: current !== "gone" && (keep ?? current === "ours"),
    current,
    dm: true,
    old: "message",
});

export const moveWebhook = (move: MoveChoice): LinkWebhook => (move.keep ? { use: "moved" } : { use: "new", dm: move.dm });

/** Discord deletes a bot's webhooks the moment it leaves, so whoever keeps them has to know. */
export const KEEP_OTHER_BOT = "Keep the other bot in the server. If it leaves, Discord deletes the webhooks it made and these macros stop.";
export const KEEP_OTHER_BOT_ONE = "Keep the other bot in the server. If it leaves, Discord deletes this webhook and their macro stops.";

const OLD_ACTIONS: Record<OldChannelAction, { label: string; description?: string }> = {
    message: { label: "Post a message saying they moved" },
    nothing: { label: "Do nothing" },
    delete: { label: "Delete the channel", description: "This is irreversible! All its messages are deleted too." },
};

function addToggle(container: ContainerBuilder, kit: RenderKit, key: string, on: boolean, title: string, text: string): void {
    addDivider(container);
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) => td.setContent(`**${title}**\n${text}`))
            .setButtonAccessory(kit.button(key, (b) => b.setLabel(on ? "Turn off" : "Turn on"))),
    );
}

export function moveScreen(
    kit: RenderKit,
    { memberId, channelId, oldChannelId, move }: { memberId: string; channelId: string; oldChannelId: string; move: MoveChoice },
): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(move.old === "delete" ? RED : YELLOW);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `### Move <@${memberId}> to <#${channelId}>?\nTheir macro stops counting in <#${oldChannelId}> and starts counting here.`,
        ),
    );
    if (move.current === "gone") {
        addDivider(container);
        container.addTextDisplayComponents((td) =>
            td.setContent("**New webhook**\nTheir old one no longer exists, so they need to paste a new one in their macro."),
        );
    } else {
        addToggle(
            container,
            kit,
            "move:keep",
            move.keep,
            "Keep the same webhook",
            move.keep
                ? `It moves to this channel, so they don't change anything in their macro.${move.current === "foreign" ? ` ${KEEP_OTHER_BOT_ONE}` : ""}`
                : "They get a new webhook and need to paste it in their macro.",
        );
    }
    if (!move.keep) {
        addToggle(
            container,
            kit,
            "move:dm",
            move.dm,
            "DM them the new webhook",
            move.dm ? `I'll send it to <@${memberId}> by DM.` : "They can get it with `/webhook`, or you can send it to them.",
        );
    }
    addDivider(container);
    container.addTextDisplayComponents((td) => td.setContent(`**What to do with <#${oldChannelId}>**`));
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("move:old", (s) =>
                s.addOptions(
                    Object.entries(OLD_ACTIONS).map(([value, { label, description }]) => ({
                        label,
                        value,
                        default: value === move.old,
                        ...(description ? { description } : {}),
                    })),
                ),
            ),
        ),
    );
    return container;
}

/** The handlers of `moveScreen`, on whichever choice is on screen. */
export function moveHandlers<S>(current: (state: S) => MoveChoice | null) {
    const change = (edit: (move: MoveChoice, value: string | undefined) => void) => (c: HandlerContext<S, never>) => {
        const move = current(c.state);
        if (move) edit(move, c.values[0]);
    };
    return {
        "move:keep": change((move) => {
            move.keep = !move.keep;
        }),
        "move:dm": change((move) => {
            move.dm = !move.dm;
        }),
        "move:old": change((move, value) => {
            if (value && value in OLD_ACTIONS) move.old = value as OldChannelAction;
        }),
    };
}

export const moveButtonStyle = (move: MoveChoice) => (move.old === "delete" ? ButtonStyle.Danger : ButtonStyle.Primary);

/** Webhooks often share a name, so each option also says when it was made. */
export function webhookSelect(kit: RenderKit, key: string, webhooks: ScannedWebhook[], selected: string | null) {
    return kit.row(
        kit.stringSelect(key, (s) =>
            s.setPlaceholder("Choose a webhook").addOptions(
                webhooks.slice(0, 25).map((w) => ({
                    label: w.name.slice(0, 100),
                    description: `Created ${w.createdAt.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })}`,
                    value: w.id,
                    default: w.id === selected,
                })),
            ),
        ),
    );
}

/** What failed in the old channel, or null. The link itself worked. */
export function oldChannelWarning({ oldFailed }: LinkResult): string | null {
    if (!oldFailed) return null;
    return `⚠️ I couldn't ${oldFailed.action === "delete" ? "delete" : "post in"} <#${oldFailed.channelId}>.`;
}

/** The member can't see the channel they were linked to, or null. The link itself worked. */
export function accessWarning({ noAccess, memberId, channelId }: LinkResult): string | null {
    return noAccess
        ? `⚠️ <@${memberId}> can't see <#${channelId}>, and I couldn't change that. Give them **View Channel** there, or give me **Manage Roles**.`
        : null;
}

/** Shows new webhooks to the admin who clicked and nobody else, in as many messages as Discord's length limit needs. */
export async function showWebhooks(c: Pick<HandlerContext<unknown, never>, "notify">, results: LinkResult[]): Promise<void> {
    const PER_MESSAGE = 10;
    const lines = results.filter((r) => r.url).map((r) => `**<@${r.memberId}>'s webhook**\n\`${r.url}\``);
    for (let i = 0; i < lines.length; i += PER_MESSAGE) await c.notify(lines.slice(i, i + PER_MESSAGE).join("\n"));
}

/** Why something failed, in words for the admin. An unexpected error is logged and stays vague. */
export function failureText(err: unknown): string {
    const described = describeCommandError(err);
    if (described.kind === "user") return described.message;
    logger.error(err instanceof Error ? err : new Error(String(err)));
    return "Something went wrong. Please try again.";
}
