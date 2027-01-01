import { ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, defineView, type ViewDefinition } from "@/define";
import type { Cog } from "@/types";

const ACCENT = 0x5865f2;

export interface ModulesDeps {
    isEnabled(module: string): boolean;
    setEnabled(module: string, enabled: boolean): Promise<void>;
}

export type ModuleRow = Pick<Cog, "name" | "title" | "description">;

/** The cogs a server can switch: the ones on by default first, then by title. */
export function moduleRows(cogs: Iterable<Cog>): ModuleRow[] {
    return [...cogs]
        .filter((cog) => cog.toggle)
        .sort((a, b) => Number(b.toggle?.default) - Number(a.toggle?.default) || (a.title ?? a.name).localeCompare(b.title ?? b.name));
}

type State = Record<string, boolean>;

/** `/modules`: one On/Off button per module. */
export function modulesView(rows: ModuleRow[], deps: ModulesDeps): ViewDefinition<State, void, void> {
    return defineView<State, void, void>({
        name: "core.modules",
        initial: () => Object.fromEntries(rows.map((row) => [row.name, deps.isEnabled(row.name)])),
        access: "invoker",
        render: (state, kit) => {
            const container = new ContainerBuilder().setAccentColor(ACCENT);
            container.addTextDisplayComponents((td) => td.setContent("## Modules"));
            addDivider(container);
            const items = rows.map((row) => {
                const on = state[row.name];
                return {
                    // The buttons go away when the menu expires, so the text shows the state too.
                    text: `\`${on ? "✅" : "❌"}\` **${row.title ?? row.name}**`,
                    note: `-# ${row.description}`,
                    button: kit.button(`toggle:${row.name}`, (b) =>
                        b.setLabel(on ? "On" : "Off").setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary),
                    ),
                };
            });
            addItems(container, items, { dividers: false, notesBeside: true });
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [container, kit.row(kit.button("close", (b) => b.setLabel("Close")))],
            };
        },
        on: {
            ...Object.fromEntries(
                rows.map((row) => [
                    `toggle:${row.name}`,
                    async (c: { state: State }) => {
                        const enabled = !c.state[row.name];
                        await deps.setEnabled(row.name, enabled);
                        c.state[row.name] = enabled;
                    },
                ]),
            ),
            close: (c) => c.done(),
        },
    });
}
