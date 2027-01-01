import { ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addItems, defineView, type ViewDefinition } from "@/define";
import { listAnd } from "@/utils/permission-names";
import { settings } from "../settings";
import type { SettingsDeps } from "./settings.view";

interface GeneratorState {
    channelId: string;
    active: boolean;
    missing: string[];
}

type GeneratorDeps = Pick<SettingsDeps, "getConfig" | "generators" | "addGenerator" | "removeGenerator" | "missingPerms">;

/** `/tempvc generator`: says whether one voice channel is a generator, with a button to change it. */
export function generatorView(deps: GeneratorDeps): ViewDefinition<GeneratorState, void, string> {
    const isActive = (channelId: string) => deps.generators().includes(channelId);

    return defineView<GeneratorState, void, string>({
        name: "tempvc.generator",
        initial: async (channelId) => ({
            channelId,
            active: isActive(channelId),
            missing: deps.missingPerms(channelId, await deps.getConfig()),
        }),
        render({ channelId, active, missing }, kit) {
            const container = new ContainerBuilder().setAccentColor(settings.accentColor);
            const warning = missing.length ? `\n-# ⚠️ I need ${listAnd(missing.map((name) => `**${name}**`))} there.` : "";
            addItems(container, [
                {
                    text: active ? `\`✅\` <#${channelId}> is a generator` : `\`❌\` <#${channelId}> is not a generator`,
                    button: kit.button("toggle", (b) =>
                        b
                            .setLabel(active ? "Stop using it" : "Make it a generator")
                            .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Success),
                    ),
                    note: `-# Joining a generator creates a new voice channel.${warning}`,
                },
            ]);
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [container, kit.row(kit.button("close", (b) => b.setLabel("Close")))],
            };
        },
        on: {
            close: (c) => c.done(),
            toggle: async ({ state }) => {
                const { channelId, active } = state;
                // Someone else may have changed it while this menu was open.
                if (isActive(channelId) === active) await (active ? deps.removeGenerator(channelId) : deps.addGenerator(channelId));
                state.active = isActive(channelId);
            },
        },
    });
}
