import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    type Guild,
    MessageFlags,
    SeparatorSpacingSize,
} from "discord.js";
import { confirm, defineView, type HandlerContext, type RenderKit, type ViewDefinition, type ViewRender } from "@/define";
import { parseDuration } from "@/utils/duration";
import { EmbedFormatter, NO_PINGS, unix } from "@/utils/format";
import { getOrCreateGuildConfig } from "../repository/guilds.repository";
import {
    createWeeklyMinimum,
    deleteWeeklyMinimum,
    getWeeklyMinimum,
    patchWeeklyMinimum,
    type WeeklyMinimumPatch,
} from "../repository/weekly-minimum.repository";
import { formatHm, schedule } from "../services/weekly-minimum.service";
import type { WeeklyMinimum } from "../types";
import { loadQuotaStatsInput } from "./quota-report.open";
import { type QuotaStatsInput, quotaStatsView } from "./quota-report.view";

const BLUE = 0x5865f2;
const RED = 0xda373c;
const DEFAULT_TARGET_S = 20 * 3600;
const WEEK_S = 7 * 86_400;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const INTRO = "Macro time every member needs each week. I show who is below it and never remove anyone.";

export interface WeeklyMinimumDeps {
    load(): Promise<{ minimum: WeeklyMinimum | null; logChannelId: string | null }>;
    /** Null when another admin set one up meanwhile. */
    create(minimum: WeeklyMinimum): Promise<WeeklyMinimum | null>;
    /** Changes only these fields and resolves with the stored row; null when it was removed meanwhile. */
    patch(patch: WeeklyMinimumPatch): Promise<WeeklyMinimum | null>;
    remove(): Promise<void>;
    loadStats(): Promise<QuotaStatsInput>;
    now(): Date;
}

export interface WeeklyMinimumState {
    minimum: WeeklyMinimum | null;
    logChannelId: string | null;
}

export function defaultWeeklyMinimumDeps(guild: Guild): WeeklyMinimumDeps {
    return {
        load: async () => {
            const [minimum, config] = await Promise.all([getWeeklyMinimum(guild.id), getOrCreateGuildConfig(guild.id)]);
            return { minimum, logChannelId: config.log_channel_id };
        },
        create: createWeeklyMinimum,
        patch: (patch) => patchWeeklyMinimum(guild.id, patch, (m) => schedule(m, new Date())),
        remove: () => deleteWeeklyMinimum(guild.id),
        loadStats: () => loadQuotaStatsInput(guild),
        now: () => new Date(),
    };
}

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);

function renderSet(m: WeeklyMinimum, logChannelId: string | null, kit: RenderKit): ViewRender {
    const container = new ContainerBuilder().setAccentColor(BLUE);
    const divider = () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    const text = (content: string) => container.addTextDisplayComponents((td) => td.setContent(content));

    text(`## Weekly minimum\n${INTRO}`);
    divider();
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) =>
                td.setContent(`**\`${formatHm(m.target_seconds)}\` every week**\nThis week closes <t:${unix(m.next_close_at)}:F>.`),
            )
            .setButtonAccessory(kit.button("edit", (b) => b.setLabel("Edit"))),
    );
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("day", (s) =>
                s.setPlaceholder("Closing day").addOptions(
                    DAYS.map((day, i) => ({
                        label: `Closes on ${day}, ${String(m.close_hour_utc).padStart(2, "0")}:00 UTC`,
                        value: String(i),
                        default: i === m.close_day_utc,
                    })),
                ),
            ),
        ),
    );
    divider();
    text("**Exempt**\nThey never count as below.");
    container.addActionRowComponents(
        kit.row(
            kit.roleSelect("exemptRoles", (s) => {
                s.setMinValues(0).setMaxValues(25).setPlaceholder("Roles");
                return m.exempt_role_ids.length > 0 ? s.setDefaultRoles(...m.exempt_role_ids) : s;
            }),
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.userSelect("exemptUsers", (s) => {
                s.setMinValues(0).setMaxValues(25).setPlaceholder("Members");
                return m.exempt_user_ids.length > 0 ? s.setDefaultUsers(...m.exempt_user_ids) : s;
            }),
        ),
    );
    divider();
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) =>
                td.setContent("**Reminder**\nPings members still below in their macro channel, 24h before the week closes."),
            )
            .setButtonAccessory(
                kit.button("remind", (b) =>
                    b.setLabel(m.remind ? "Turn off" : "Turn on").setStyle(m.remind ? ButtonStyle.Danger : ButtonStyle.Success),
                ),
            ),
    );
    text(
        logChannelId
            ? `**Report**\nPosted in <#${logChannelId}> when the week closes.`
            : "**Report**\n⚠️ Not posted yet: pick a log channel in `/admin settings`.",
    );
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [
            container,
            row(
                kit.button("report", (b) => b.setLabel("Who is below")),
                kit.button("remove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
                kit.button("back", (b) => b.setLabel("Back")),
            ),
        ],
        allowedMentions: NO_PINGS,
    };
}

function render(s: WeeklyMinimumState, kit: RenderKit): ViewRender {
    if (s.minimum) return renderSet(s.minimum, s.logChannelId, kit);
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [
            new ContainerBuilder().setAccentColor(BLUE).addTextDisplayComponents((td) => td.setContent(`## Weekly minimum\n${INTRO}`)),
            row(
                kit.button("edit", (b) => b.setLabel("Set up").setStyle(ButtonStyle.Primary)),
                kit.button("back", (b) => b.setLabel("Back")),
            ),
        ],
        allowedMentions: NO_PINGS,
    };
}

type Ctx = HandlerContext<WeeklyMinimumState, void>;

/** The Weekly minimum screen of `/admin quotas`. Every change saves at once. */
export function weeklyMinimumView(guildId: string, deps: WeeklyMinimumDeps): ViewDefinition<WeeklyMinimumState, void, void> {
    /** Another admin may have this menu open too, so only the field changed here is saved. */
    async function save(c: Ctx, patch: WeeklyMinimumPatch): Promise<void> {
        c.state.minimum = await deps.patch(patch);
        if (!c.state.minimum) await c.notify("Someone removed the weekly minimum, so nothing was saved.");
    }

    return defineView<WeeklyMinimumState, void, void>({
        name: "biomehunt.weekly-minimum",
        initial: () => deps.load(),
        render,
        on: {
            back: (c) => c.done(),
            edit: async (c) => {
                const m = c.state.minimum;
                const values = await c.modal({
                    title: "Weekly minimum",
                    fields: [
                        {
                            key: "target",
                            label: "Macro time each week (e.g. 20h)",
                            value: formatHm(m?.target_seconds ?? DEFAULT_TARGET_S),
                            required: true,
                            maxLength: 12,
                        },
                        {
                            key: "hour",
                            label: "Hour the week closes, in UTC (0-23)",
                            value: String(m?.close_hour_utc ?? 0),
                            required: true,
                            maxLength: 2,
                        },
                    ],
                });
                if (!values) return;
                const target = parseDuration(values.target ?? "", "h");
                if (!target || target > WEEK_S) {
                    await c.notify("That time isn't valid. Try `20h` or `1h 30m`, up to 7 days.");
                    return;
                }
                const raw = (values.hour ?? "").trim();
                if (!/^\d{1,2}$/.test(raw) || Number(raw) > 23) {
                    await c.notify("The hour must be a number from 0 to 23.");
                    return;
                }
                const hour = Number(raw);
                if (m) {
                    await save(c, {
                        ...(target !== m.target_seconds && { target_seconds: target }),
                        ...(hour !== m.close_hour_utc && { close_hour_utc: hour }),
                    });
                    return;
                }
                const first = {
                    guild_id: guildId,
                    target_seconds: target,
                    close_day_utc: 0,
                    close_hour_utc: hour,
                    exempt_role_ids: [],
                    exempt_user_ids: [],
                    remind: true,
                };
                c.state.minimum = await deps.create(schedule(first, deps.now()));
                if (c.state.minimum) return;
                c.state.minimum = (await deps.load()).minimum;
                await c.notify("Another admin just set up the weekly minimum, so yours wasn't saved. This is theirs.");
            },
            day: async (c) => {
                const m = c.state.minimum;
                const day = Number(c.values[0]);
                if (m && day !== m.close_day_utc) await save(c, { close_day_utc: day });
            },
            exemptRoles: (c) => save(c, { exempt_role_ids: [...c.values] }),
            exemptUsers: (c) => save(c, { exempt_user_ids: [...c.values] }),
            // Turned on in the last 24h, it starts next week instead of pinging everyone on the spot.
            remind: async (c) => {
                const m = c.state.minimum;
                if (m) await save(c, { remind: !m.remind });
            },
            report: async (c) => {
                await c.open(quotaStatsView, { ...(await deps.loadStats()), child: true, tab: "week" });
            },
            remove: async (c) => {
                const removed = await c.open(
                    confirm({
                        name: "biomehunt.weekly-minimum-remove",
                        title: "Remove the weekly minimum?",
                        body: "Its exempt list goes too. Macro time stays.",
                        color: RED,
                        confirmLabel: "Remove",
                        confirmStyle: ButtonStyle.Danger,
                        cancelStyle: ButtonStyle.Secondary,
                        onConfirm: async () => {
                            await deps.remove();
                            return EmbedFormatter.success("Removed.");
                        },
                    }),
                    undefined,
                );
                if (removed) c.state.minimum = null;
            },
        },
    });
}
