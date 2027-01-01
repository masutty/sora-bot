import { ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, defineView, type RenderKit } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { ALL_FORMATS, FORMATS } from "../constants/formats.constants";
import { savePreferences } from "../repository/preferences.repository";
import { cityOf, offsetAt, readZone } from "../services/zone";
import { settings } from "../settings";
import type { Format, Preferences } from "../types";
import { UNKNOWN_ZONE, ZONE_FIELD, ZONE_FORM } from "./zone.form";

const box = (text: string) =>
    new ContainerBuilder().setAccentColor(settings.colors.accent).addTextDisplayComponents((td) => td.setContent(text));

/** Several formats: one line each. Only one: a code block, which has Discord's copy button. */
export function timeText(ms: number, formats: Format[]): string {
    const tags = formats.map((f) => `<t:${Math.floor(ms / 1000)}:${f}>`);
    return tags.length === 1 ? `${tags[0]}\n\`\`\`\n${tags[0]}\n\`\`\`` : tags.map((tag) => `\`${tag}\` ${tag}`).join("\n");
}

const EXAMPLE_MS = Date.UTC(2026, 11, 26, 7, 47, 5);
/** Discord can't show a timestamp inside a select. */
function example(format: Format): string {
    if (format === "R") return "in 10 hours";
    const time = { hour: "2-digit", minute: "2-digit" } as const;
    const date = { day: "numeric", month: "long", year: "numeric" } as const;
    const show = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(EXAMPLE_MS);
    const examples: Record<Exclude<Format, "R">, () => string> = {
        t: () => show(time),
        T: () => show({ ...time, second: "2-digit" }),
        d: () => show({ day: "2-digit", month: "2-digit", year: "numeric" }),
        D: () => show(date),
        f: () => `${show(date)} ${show(time)}`,
        F: () => `${show({ weekday: "long" })}, ${show(date)} ${show(time)}`,
    };
    return examples[format]();
}

export interface TimeInput {
    /** The time shown before the preferences. Null opens the preferences on their own. */
    ms: number | null;
    prefs: Preferences;
}
export interface TimeState extends TimeInput {
    inPrefs: boolean;
}

function preferences({ ms, prefs }: TimeState, kit: RenderKit, now: number): (ContainerBuilder | ReturnType<RenderKit["row"]>)[] {
    const { zone, dateOrder, formats } = prefs;
    const clock = zone && new Date(now + offsetAt(zone, now)).toISOString().slice(11, 16);
    const select = (key: string, options: Format[], chosen: Format[], max: number) =>
        kit.row(
            kit.stringSelect(key, (s) =>
                s
                    .setMinValues(1)
                    .setMaxValues(max)
                    .addOptions(
                        options.map((f) => ({ label: FORMATS[f], description: example(f), value: f, default: chosen.includes(f) })),
                    ),
            ),
        );
    const container = box("## Time preferences\n**Formats**").addActionRowComponents(
        select("formats", ALL_FORMATS, formats, ALL_FORMATS.length) as never,
    );
    if (formats.length > 1)
        container
            .addTextDisplayComponents((td) => td.setContent("**Shown first**"))
            .addActionRowComponents(select("first", formats, formats.slice(0, 1), 1) as never);
    addDivider(container);
    addItems(
        container,
        [
            {
                text: `**Time zone**\n${zone ? `${cityOf(zone)}, ${clock} now` : "Not set"}`,
                button: kit.button("zone", (b) => b.setLabel("Edit")),
            },
            {
                text: `**Dates**\n${dateOrder === "dm" ? "25/12" : "12/25"} is 25 December`,
                button: kit.button("order", (b) => b.setLabel(dateOrder === "dm" ? "Use month/day" : "Use day/month")),
            },
        ],
        { dividers: false },
    );
    const leave = ms === null ? kit.button("close", (b) => b.setLabel("Close")) : kit.button("back", (b) => b.setLabel("Back"));
    return [container, kit.row(leave)];
}

/** The answer of `/time`, and the preferences behind its button. It is only ever opened privately, for its owner. */
export function timeView(save: typeof savePreferences = savePreferences, now: () => number = Date.now) {
    const update = async (c: { state: TimeState; user: { id: string } }, change: Partial<Preferences>) => {
        const prefs = { ...c.state.prefs, ...change };
        await save(c.user.id, prefs);
        c.state.prefs = prefs;
    };
    return defineView<TimeState, void, TimeInput>({
        name: "time.card",
        timeoutMs: settings.viewTimeoutMs,
        initial: (input) => ({ ...input, inPrefs: input.ms === null }),
        render: (state, kit) => ({
            components:
                state.inPrefs || state.ms === null
                    ? preferences(state, kit, now())
                    : [
                          box(timeText(state.ms, state.prefs.formats)),
                          kit.row(kit.button("prefs", (b) => b.setLabel("Preferences").setStyle(ButtonStyle.Secondary))),
                      ],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_PINGS,
        }),
        on: {
            close: (c) => c.done(),
            prefs: (c) => {
                c.state.inPrefs = true;
            },
            back: (c) => {
                c.state.inPrefs = false;
            },
            formats: async (c) => {
                const picked = ALL_FORMATS.filter((f) => c.values.includes(f));
                const first = c.state.prefs.formats[0];
                // The one shown first stays first while it is still picked.
                const formats = first && picked.includes(first) ? [first, ...picked.filter((f) => f !== first)] : picked;
                if (formats.length > 0) await update(c, { formats });
            },
            first: async (c) => {
                const { formats } = c.state.prefs;
                const first = formats.find((f) => f === c.values[0]);
                if (first) await update(c, { formats: [first, ...ALL_FORMATS.filter((f) => f !== first && formats.includes(f))] });
            },
            order: (c) => update(c, { dateOrder: c.state.prefs.dateOrder === "dm" ? "md" : "dm" }),
            zone: async (c) => {
                const values = await c.modal(ZONE_FORM);
                if (!values) return;
                const zone = readZone(values[ZONE_FIELD] ?? "");
                if (zone) await update(c, { zone });
                else await c.notify(UNKNOWN_ZONE);
            },
        },
    });
}
