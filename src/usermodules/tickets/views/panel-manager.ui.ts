import { ActionRowBuilder, type ButtonBuilder, ContainerBuilder } from "discord.js";
import { paginationRow, type RenderKit, type ViewRender } from "@/define";
import { settings } from "../settings";
import { type ManagerState, pageCount } from "./panel-manager.state";

export type Parts = NonNullable<ViewRender["components"]>[number][];

export const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
export const accent = (color?: number | null) => new ContainerBuilder().setAccentColor(color ?? settings.accentColor);
export const text = (box: ContainerBuilder, content: string) => box.addTextDisplayComponents((td) => td.setContent(content));

export const pageSlice = <T>(items: T[], page: number) => items.slice(page * settings.listPerPage, (page + 1) * settings.listPerPage);

/** The footer every list screen shares: pagination (when needed) then the button row. */
export function listFooter(s: ManagerState, kit: RenderKit, count: number, buttons: ButtonBuilder[]): Parts {
    const parts: Parts = [];
    if (pageCount(count) > 1) parts.push(paginationRow(kit, s.page, pageCount(count)));
    parts.push(row(...buttons));
    return parts;
}
