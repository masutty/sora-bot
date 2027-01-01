import { ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, defineView, type HandlerContext, UserFacingError, type ViewDefinition } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { applyPatch, PATCHES, type Patch, type PatchDeps } from "../services/patches.service";

const BLURPLE = 0x5865f2;
const GREEN = 0x248046;

interface State {
    result: string | null;
    /** The last refused value, given back when the form opens again. */
    refused: string;
}

/** `/patch`: every patch with a button that asks for its data and applies it. */
export function patchesView(deps: PatchDeps): ViewDefinition<State, void, void> {
    const apply = (patch: Patch) => async (c: HandlerContext<State, void>) => {
        const values = await c.modal({
            title: patch.title,
            fields: [{ key: "data", label: patch.dataLabel, required: true, value: c.state.refused }],
        });
        if (!values) return;
        try {
            Object.assign(c.state, { result: await applyPatch(patch.name, values.data, deps), refused: "" });
        } catch (err) {
            if (!(err instanceof UserFacingError)) throw err;
            Object.assign(c.state, { result: null, refused: values.data });
            await c.notify(err.message);
        }
    };

    return defineView<State, void, void>({
        name: "patches.menu",
        initial: () => ({ result: null, refused: "" }),
        access: "invoker",
        render: (state, kit) => {
            const container = new ContainerBuilder().setAccentColor(state.result ? GREEN : BLURPLE);
            container.addTextDisplayComponents((td) => td.setContent("## Patches"));
            addDivider(container);
            const items = PATCHES.map((patch) => ({
                text: `**${patch.title}**`,
                note: patch.description,
                button: kit.button(`apply:${patch.name}`, (b) => b.setLabel("Apply").setStyle(ButtonStyle.Secondary)),
            }));
            addItems(container, items, { dividers: false, notesBeside: true });
            const { result } = state;
            if (result) {
                addDivider(container);
                container.addTextDisplayComponents((td) => td.setContent(result));
            }
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [container, kit.row(kit.button("close", (b) => b.setLabel("Close")))],
                allowedMentions: NO_PINGS,
            };
        },
        on: {
            ...Object.fromEntries(PATCHES.map((patch) => [`apply:${patch.name}`, apply(patch)])),
            close: (c) => c.done(),
        },
    });
}
