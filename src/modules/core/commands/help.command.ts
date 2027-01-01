import { ButtonStyle, ContainerBuilder, MessageFlags, SeparatorSpacingSize, SlashCommandBuilder } from "discord.js";
import { isAllowed } from "@/core/command/command-dispatch";
import { isCommandEnabled } from "@/core/modules/module-state";
import type { RenderKit } from "@/core/view/view";
import { buildHelpContainer, defineCommand, defineView, UserFacingError } from "@/define";
import { CommandCategory, type CommandDefinition } from "@/types";
import { clip } from "@/utils/text";
import { config } from "../../../config";
import { canSee, type SearchViewer } from "./search.command";

const ACCENT = 0x5865f2;
/** How much of the typed name an error repeats. */
const MAX_ECHO = 50;
/** Discord allows 40 components a message, and nine modules with Close take all of them. Past this many modules the Open buttons won't fit. */
const MAX_OPEN_BUTTONS = 9;

export interface HelpEntry {
    name: string;
    description: string;
    aliases: string[];
}

export interface HelpModule {
    title: string;
    commands: HelpEntry[];
}

/**
 * The commands the viewer can run in the mode they called help from, grouped by module in
 * title order. A command with `aliasOf` is listed as an alias of that command, not on its own.
 */
export async function helpModules(commands: CommandDefinition[], viewer: SearchViewer): Promise<HelpModule[]> {
    const modules = new Map<string, HelpEntry[]>();
    const byName = new Map<string, HelpEntry>();
    const aliases: CommandDefinition[] = [];
    for (const cmd of commands) {
        if (cmd.contextMenu || !isAllowed(cmd, viewer.mode, null) || !(await canSee(cmd, viewer))) continue;
        if (cmd.aliasOf) {
            aliases.push(cmd);
            continue;
        }
        const entry = { name: cmd.name, description: cmd.description, aliases: [] };
        byName.set(cmd.name, entry);
        const title = cmd.module ?? "Other";
        modules.set(title, [...(modules.get(title) ?? []), entry]);
    }
    for (const alias of aliases) byName.get(alias.aliasOf ?? "")?.aliases.push(alias.name);
    return [...modules].map(([title, list]) => ({ title, commands: list })).sort((a, b) => a.title.localeCompare(b.title));
}

const divider = (container: ContainerBuilder) =>
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));

const close = (kit: RenderKit) => kit.button("close", (b) => b.setLabel("Close"));

const code = (text: string) => `\`${text}\``;

function homeScreen(modules: HelpModule[], invoke: string, kit: RenderKit): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(ACCENT);
    container.addTextDisplayComponents((td) =>
        td.setContent(`## Commands\nUse ${code(`${invoke}help <command>`)} to see how a command works.`),
    );
    const buttons = modules.length <= MAX_OPEN_BUTTONS;
    modules.forEach((module, i) => {
        divider(container);
        const names = module.commands
            .flatMap((c) => [c.name, ...c.aliases])
            .map(code)
            .join(" ");
        const text = `**${module.title}**\n${names}`;
        if (!buttons) {
            container.addTextDisplayComponents((td) => td.setContent(text));
            return;
        }
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(text))
                .setButtonAccessory(kit.button(`open:${i}`, (b) => b.setLabel("Open").setStyle(ButtonStyle.Secondary))),
        );
    });
    return container;
}

function moduleScreen(module: HelpModule, invoke: string): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(ACCENT);
    container.addTextDisplayComponents((td) => td.setContent(`## ${module.title}`));
    divider(container);
    const lines = module.commands.map((c) => {
        const also = c.aliases.length ? ` Also ${c.aliases.map((a) => code(invoke + a)).join(", ")}.` : "";
        return `${code(invoke + c.name)} - ${c.description}${also}`;
    });
    container.addTextDisplayComponents((td) => td.setContent(lines.join("\n")));
    return container;
}

/** The command list: every module on one page, Open shows one module with its descriptions. */
export function helpView(modules: HelpModule[], invoke: string) {
    return defineView<{ open: number | null }, void, void>({
        name: "core.help",
        initial: () => ({ open: null }),
        render: ({ open }, kit) => {
            const module = open === null ? undefined : modules[open];
            if (!module) return { flags: MessageFlags.IsComponentsV2, components: [homeScreen(modules, invoke, kit), kit.row(close(kit))] };
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [
                    moduleScreen(module, invoke),
                    kit.row(
                        kit.button("back", (b) => b.setLabel("Back").setStyle(ButtonStyle.Secondary)),
                        close(kit),
                    ),
                ],
            };
        },
        on: {
            close: (c) => c.done(),
            back: (c) => {
                c.state.open = null;
            },
            ...Object.fromEntries(
                modules.map((_, i) => [
                    `open:${i}`,
                    (c: { state: { open: number | null } }) => {
                        c.state.open = i;
                    },
                ]),
            ),
        },
    });
}

// ─── Command ──────────────────────────────────────────────────────────────────

export default defineCommand({
    name: "help",
    description: "Lists all available commands.",
    category: CommandCategory.UTILITY,
    showOnHelp: false,

    options: new SlashCommandBuilder().addStringOption((opt) =>
        opt.setName("command").setDescription("Command name to check details").setRequired(false),
    ),

    async run(ctx) {
        const cmdName = ctx.args.getString("command");
        const useFlagStyle = ctx.mode === "prefix" && config.bot.allowArgsAsFlags;

        // Detail view
        if (cmdName) {
            const typed = clip(cmdName.replaceAll("`", "").trim(), MAX_ECHO);
            const [base, ...path] = cmdName.trim().toLowerCase().split(/\s+/);
            const cmd = ctx.client.commands.get(base);
            // A bot owner's command doesn't exist for anyone else, here either.
            const isHidden = !cmd?.showOnHelp || (cmd.botOwnerOnly && !config.bot.ownerIds.includes(ctx.user.id));
            if (!cmd || isHidden || !isCommandEnabled(cmd, ctx.guild?.id ?? null)) {
                throw new UserFacingError(`Command \`${typed}\` not found.`);
            }
            const aliases = ctx.client.commands
                .getAll()
                .filter((c) => c.aliasOf === cmd.name)
                .map((c) => c.name);
            const container = buildHelpContainer(ctx.invokePrefix, cmd, path, useFlagStyle, ctx.mode, aliases);
            if (!container) throw new UserFacingError(`Subcommand \`${typed}\` not found.`);
            await ctx.reply({ flags: MessageFlags.IsComponentsV2, components: [container] });
            return;
        }

        // List view
        const modules = await helpModules(ctx.client.commands.getAll(), {
            user: ctx.user,
            member: ctx.member,
            inGuild: ctx.guild !== null,
            guildId: ctx.guild?.id,
            mode: ctx.mode,
            prefix: ctx.invokePrefix,
        });
        await ctx.open(helpView(modules, ctx.mode === "slash" ? "/" : ctx.invokePrefix), undefined);
    },
});
