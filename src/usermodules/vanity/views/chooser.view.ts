import { ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import { defineView, paginationHandlers, paginationRow } from "@/define";
import { listAnd } from "@/utils/permission-names";
import type { VanityChoices, VanityService } from "../services/vanity.service";

/** Discord's limit of options in one select. */
const PER_PAGE = 25;
const ACCENT = 0x5865f2;

export interface ChooserDeps {
    /** The role's name, for the select's labels (a select can't show mentions). */
    roleName(roleId: string): string;
    apply: VanityService["apply"];
}

export interface ChooserInput extends VanityChoices {
    guildId: string;
    userId: string;
}

interface ChooserState extends ChooserInput {
    page: number;
    /** What the last pick did. */
    note: string | null;
}

const pagesOf = (s: { roles: unknown[] }) => Math.max(1, Math.ceil(s.roles.length / PER_PAGE));
const pageRoles = (s: ChooserState) => s.roles.slice(s.page * PER_PAGE, (s.page + 1) * PER_PAGE);

function unreachableLine(ids: string[]): string {
    const one = ids.length === 1;
    return `I can't give ${listAnd(ids.map((id) => `<@&${id}>`))} anymore, so ${one ? "it's" : "they're"} not in the list.`;
}

/** The member's own vanity roles, 25 per page: what they pick on a page is what they have of that page. */
export function chooserView(deps: ChooserDeps) {
    return defineView<ChooserState, void, ChooserInput>({
        name: "vanity.chooser",
        initial: (input) => ({ ...input, page: 0, note: null }),
        render: (s, kit) => {
            const container = new ContainerBuilder().setAccentColor(ACCENT);
            container.addTextDisplayComponents((td) => td.setContent("## Vanity roles"));
            if (s.unreachable.length) container.addTextDisplayComponents((td) => td.setContent(unreachableLine(s.unreachable)));
            const page = pageRoles(s);
            if (page.length > 0)
                container.addActionRowComponents(
                    kit.row(
                        kit.stringSelect("roles", (sel) =>
                            sel
                                .setPlaceholder("Pick the roles you want")
                                .setMinValues(0)
                                .setMaxValues(page.length)
                                .addOptions(page.map((r) => ({ label: deps.roleName(r.id).slice(0, 100), value: r.id, default: r.on }))),
                        ),
                    ) as never,
                );
            if (s.note) {
                container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
                container.addTextDisplayComponents((td) => td.setContent(s.note ?? ""));
            }
            const pages = pagesOf(s);
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [
                    container,
                    ...(pages > 1 ? [paginationRow(kit, s.page, pages)] : []),
                    kit.row(kit.button("close", (b) => b.setLabel("Close"))),
                ],
            };
        },
        on: {
            close: (c) => c.done(),
            ...paginationHandlers<ChooserState>({ pages: pagesOf }),
            roles: async (c) => {
                const ids = pageRoles(c.state).map((r) => r.id);
                const result = await deps.apply({ guildId: c.state.guildId, userId: c.state.userId, pageRoles: ids, picked: c.values });
                c.state.note = result.text;
                const on = new Set(result.on);
                for (const r of c.state.roles) if (ids.includes(r.id)) r.on = on.has(r.id);
            },
        },
    });
}
