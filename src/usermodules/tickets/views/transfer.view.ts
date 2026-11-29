import { MessageFlags, type StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder } from "discord.js";
import { defineView, type ViewDefinition } from "@/define";
import { NO_PINGS } from "@/utils/format";
import type { TypeRow } from "../types";

interface TransferState {
    types: TypeRow[];
    line?: string;
}

/** A private Components V2 line. */
const notice = (text: string) => ({
    components: [new TextDisplayBuilder().setContent(text)],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: NO_PINGS,
});

export function transferView(
    types: TypeRow[],
    run: (newTypeId: number) => Promise<string>,
    current: string,
): ViewDefinition<TransferState, void, void> {
    return defineView<TransferState, void, void>({
        name: "tickets.transfer",
        initial: () => ({ types }),
        render: (s, kit) => {
            if (s.line) return notice(s.line);
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [
                    new TextDisplayBuilder().setContent(`**Transfer ticket**\nCurrent type: ${current}`),
                    kit.row(
                        kit.stringSelect("type", (m: StringSelectMenuBuilder) =>
                            m
                                .setPlaceholder("New type")
                                .addOptions(
                                    s.types.map((t) =>
                                        new StringSelectMenuOptionBuilder().setLabel(t.name.slice(0, 100)).setValue(String(t.id)),
                                    ),
                                ),
                        ),
                    ),
                ],
            };
        },
        on: {
            type: async (c) => {
                const value = Number(c.values[0]);
                if (!Number.isInteger(value)) return;
                const line = await run(value);
                c.done();
                return { ...c.state, line };
            },
        },
    });
}
