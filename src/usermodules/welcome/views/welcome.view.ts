import { ButtonStyle, PermissionFlagsBits } from "discord.js";
import { confirm, defineView, type HandlerContext, UserFacingError, type ViewDefinition } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { youNeed } from "@/utils/permission-names";
import { CREATE_FAILED } from "../services/channel.service";
import { settings } from "../settings";
import type { Configs, Kind, MessageConfig, MessagePatch } from "../types";
import { type BuiltMessage, buildMessage } from "./message.view";
import { hex, renderWelcome, type ScreenDeps } from "./welcome.screens";

/** What the View needs that would otherwise be a database or Discord call, injected so its tests never hit either. */
export interface WelcomeDeps extends ScreenDeps {
    load(): Promise<Configs>;
    save(kind: Kind, patch: MessagePatch): Promise<MessageConfig>;
    /** False when it has no channel. */
    turnOn(kind: Kind): Promise<boolean>;
    /** False when its channel is no longer `replacing`. */
    fillChannel(kind: Kind, channelId: string, replacing: string | null): Promise<boolean>;
    /** A text or announcement channel of this server. */
    isPostable(channelId: string): boolean;
    createChannel(name: string): Promise<string>;
    deleteChannel(channelId: string): Promise<void>;
    send(channelId: string, message: BuiltMessage & { allowedMentions: typeof NO_PINGS }): Promise<void>;
    isAdmin(userId: string): Promise<boolean>;
}

export interface WelcomeState {
    screen: "overview" | Kind;
    configs: Configs;
    /** Refused form values, put back in the form the next time it opens. */
    drafts: Partial<Record<Kind, { message?: string; color?: string; image?: string }>>;
    /** Made by "Create channel", so another press reuses it. */
    created: Partial<Record<Kind, string>>;
}

type Context = HandlerContext<WelcomeState, void>;
type Handler = (c: Context) => Promise<void> | void;

const NOT_ADMIN = youNeed(PermissionFlagsBits.Administrator, "use this menu");

/** A color as typed, `null` for the default, `undefined` when it isn't one. */
export function parseColor(raw: string): number | null | undefined {
    const value = raw.trim();
    if (!value) return null;
    const match = /^#?([0-9a-f]{6})$/i.exec(value);
    return match ? Number.parseInt(match[1] as string, 16) : undefined;
}

/** An https address, `null` for none, `undefined` when it isn't one. */
export function parseImageUrl(raw: string): string | null | undefined {
    const value = raw.trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:" || !url.hostname.includes(".")) return undefined;
        return url.href.length <= settings.maxImageUrlLength ? url.href : undefined;
    } catch {
        return undefined;
    }
}

const typedBlock = (text: string) => `\`\`\`\n${text.replaceAll("```", "`\u200b``").slice(0, 1700)}\n\`\`\``;

export function welcomeView(deps: WelcomeDeps): ViewDefinition<WelcomeState, void, void> {
    const stillAdmin = async (c: Context): Promise<boolean> => {
        if (await deps.isAdmin(c.user.id)) return true;
        await c.notify(NOT_ADMIN);
        return false;
    };

    /** The click says who it is, not what they may still change. */
    const guarded =
        (handler: Handler): Handler =>
        async (c) => {
            if (await stillAdmin(c)) await handler(c);
        };

    /** A handler of the message being edited. */
    const onEditor = (handler: (c: Context, kind: Kind) => Promise<void> | void): Handler =>
        guarded(async (c) => {
            if (c.state.screen !== "overview") await handler(c, c.state.screen);
        });

    const patch = async (c: Context, kind: Kind, values: MessagePatch) => {
        c.state.configs[kind] = await deps.save(kind, values);
    };

    async function create(c: Context, kind: Kind): Promise<void> {
        const s = c.state;
        s.configs = await deps.load();
        const { channelId: current, style } = s.configs[kind];
        if (current && deps.channelProblem(current, style)?.type !== "gone") return;

        const made = s.created[kind];
        const reused = made && deps.isPostable(made) ? made : null;
        let channelId = reused;
        if (!channelId) {
            try {
                channelId = await deps.createChannel(settings.channelNames[kind]);
            } catch (err) {
                if (!(err instanceof UserFacingError)) throw err;
                return void (await c.notify(CREATE_FAILED));
            }
        }
        let filled = false;
        try {
            filled = await deps.fillChannel(kind, channelId, current);
        } finally {
            // Nothing points at a channel made for nothing.
            if (!reused && !filled) await deps.deleteChannel(channelId);
        }
        s.configs = await deps.load();
        if (!filled) return void (await c.notify("Someone else just picked a channel, so I didn't change it."));
        s.created[kind] = channelId;
    }

    const open = (kind: Kind): Handler =>
        guarded(async (c) => {
            c.state.configs = await deps.load();
            c.state.screen = kind;
        });

    return defineView<WelcomeState, void, void>({
        name: "welcome.menu",
        initial: async () => ({ screen: "overview", configs: await deps.load(), drafts: {}, created: {} }),
        render: (s, kit) => renderWelcome(s, kit, deps),
        on: {
            "edit:welcome": open("welcome"),
            "edit:goodbye": open("goodbye"),
            create: onEditor(create),
            close: (c) => c.done(),
            back: (c) => {
                c.state.screen = "overview";
            },

            toggle: onEditor(async (c, kind) => {
                if (c.state.configs[kind].enabled) return patch(c, kind, { enabled: false });
                const on = await deps.turnOn(kind);
                c.state.configs = await deps.load();
                if (!on) await c.notify(`The ${kind} message needs a channel. Pick one first, then turn it on.`);
            }),

            channel: onEditor(async (c, kind) => {
                const channelId = c.values[0] ?? null;
                if (channelId && !deps.isPostable(channelId)) {
                    return void (await c.notify("Pick a text or announcement channel from this server."));
                }
                const wasOn = c.state.configs[kind].enabled;
                await patch(c, kind, channelId ? { channelId } : { channelId: null, enabled: false });
                if (!channelId && wasOn) await c.notify(`The ${kind} message is now off, because it has no channel.`);
            }),

            style: onEditor((c, kind) => patch(c, kind, { style: c.state.configs[kind].style === "plain" ? "container" : "plain" })),
            avatar: onEditor((c, kind) => patch(c, kind, { showAvatar: !c.state.configs[kind].showAvatar })),

            message: onEditor(async (c, kind) => {
                const draft = c.state.drafts[kind] ?? {};
                const values = await c.modal({
                    title: `${kind === "welcome" ? "Welcome" : "Goodbye"} message`,
                    fields: [
                        {
                            key: "text",
                            label: "Message",
                            style: "paragraph",
                            maxLength: settings.maxTemplateLength,
                            value: draft.message ?? c.state.configs[kind].template ?? settings.defaultTemplates[kind],
                        },
                    ],
                });
                // Time passes while someone types, so the check runs again.
                if (!values || !(await stillAdmin(c))) return;
                const typed = values.text ?? "";
                const text = typed.trim();
                const refusal = !text
                    ? "The message can't be empty."
                    : text.length > settings.maxTemplateLength
                      ? `The message can be at most ${settings.maxTemplateLength} characters.`
                      : null;
                if (refusal) {
                    // Only a text that fits goes back in the form: Discord refuses a longer prefill.
                    const message = typed.slice(0, settings.maxTemplateLength);
                    c.state.drafts[kind] = { ...draft, message: message.trim() ? message : undefined };
                    return void (await c.notify(text ? `${refusal} This is what you typed:\n${typedBlock(typed)}` : refusal));
                }
                await patch(c, kind, { template: text === settings.defaultTemplates[kind] ? null : text });
                c.state.drafts[kind] = { ...draft, message: undefined };
            }),

            look: onEditor(async (c, kind) => {
                const draft = c.state.drafts[kind] ?? {};
                const config = c.state.configs[kind];
                const values = await c.modal({
                    title: "Color and image",
                    fields: [
                        {
                            key: "color",
                            label: "Color as hex (empty uses the default)",
                            required: false,
                            maxLength: 7,
                            placeholder: hex(settings.defaultColors[kind]),
                            value: (draft.color ?? (config.accentColor === null ? "" : hex(config.accentColor))) || undefined,
                        },
                        {
                            key: "image",
                            label: "Image address (empty shows none)",
                            required: false,
                            maxLength: settings.maxImageUrlLength,
                            placeholder: "https://",
                            value: (draft.image ?? config.imageUrl) || undefined,
                        },
                    ],
                });
                // Time passes while someone types, so the check runs again.
                if (!values || !(await stillAdmin(c))) return;
                const { color = "", image = "" } = values;
                const accentColor = parseColor(color);
                const imageUrl = parseImageUrl(image);
                if (accentColor === undefined || imageUrl === undefined) {
                    c.state.drafts[kind] = { ...draft, color, image };
                    const reasons = [
                        accentColor === undefined ? "The color isn't a hex code like #5865f2." : null,
                        imageUrl === undefined ? "The image needs to be an https:// address." : null,
                    ].filter(Boolean);
                    return void (await c.notify(`${reasons.join(" ")} This is what you typed:\n${typedBlock(`${color}\n${image}`)}`));
                }
                await patch(c, kind, { accentColor, imageUrl });
                c.state.drafts[kind] = { ...draft, color: undefined, image: undefined };
            }),

            test: onEditor(async (c, kind) => {
                c.state.configs = await deps.load();
                const config = c.state.configs[kind];
                if (!config.channelId) return void (await c.notify("Pick a channel first."));
                const { person, server } = deps.sample();
                try {
                    await deps.send(config.channelId, { ...buildMessage(config, person, server), allowedMentions: NO_PINGS });
                } catch {
                    const needed =
                        config.style === "container" ? "View Channel, Send Messages and Embed Links" : "View Channel and Send Messages";
                    return void (await c.notify(`I couldn't post in <#${config.channelId}>. Check that I have ${needed} there.`));
                }
                await c.notify(`Test sent to <#${config.channelId}>.`);
            }),

            reset: onEditor(async (c, kind) => {
                await c.open(
                    confirm({
                        name: "welcome.reset",
                        title: `Reset the ${kind} text?`,
                        body: "Your text will be lost.",
                        color: 0xda373c,
                        confirmLabel: "Reset",
                        confirmStyle: ButtonStyle.Danger,
                        onConfirm: async () => {
                            if (!(await deps.isAdmin(c.user.id))) throw new UserFacingError(NOT_ADMIN);
                            await deps.save(kind, { template: null });
                            return EmbedFormatter.success("Text reset.");
                        },
                    }),
                    undefined,
                );
                c.state.configs = await deps.load();
                c.state.drafts[kind] = { ...c.state.drafts[kind], message: undefined };
            }),
        },
    });
}
