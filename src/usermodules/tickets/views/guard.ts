import type { Guild } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { type HandlerContext, type HandlerResult, type ModalSpec, UserFacingError } from "@/define";
import { isTicketAdmin } from "../services/access";
import { type GuildRow, TicketsError } from "../types";

export const ADMIN_ONLY = "Only Ticket Admins can use this.";

export interface Actor {
    ticketAdmin: boolean;
    /** Discord's own Administrator: only they change who the Ticket Admins are. */
    administrator: boolean;
    /** Holds Mention Everyone, so they may make the bot mention a role nobody else can. */
    mentionEveryone: boolean;
    /** The bot sees channels they may not: picking one of those would show or use what is hidden from them. */
    canSee(channelId: string): boolean;
}

/** Who the menu's owner is right now: a role taken away while a menu is open has to count. */
export type Who = () => Promise<Actor>;

export function actorOf(guild: Guild, userId: string, getGuild: (guildId: string) => Promise<GuildRow>): Who {
    return async () => {
        const [member, row] = await Promise.all([
            // The GuildMembers intent keeps the cache current, so this costs no request before a modal.
            guild.members.fetch(userId).catch(() => null),
            getGuild(guild.id),
        ]);
        if (!member) return { ticketAdmin: false, administrator: false, mentionEveryone: false, canSee: () => false };
        const access = {
            id: userId,
            roleIds: [...member.roles.cache.keys()],
            hasAdministrator: member.permissions.has(PermissionFlagsBits.Administrator),
        };
        return {
            ticketAdmin: isTicketAdmin(access, row),
            administrator: access.hasAdministrator,
            mentionEveryone: member.permissions.has(PermissionFlagsBits.MentionEveryone),
            canSee: (channelId) =>
                guild.channels.cache.get(channelId)?.permissionsFor(member).has(PermissionFlagsBits.ViewChannel) ?? false,
        };
    };
}

export async function assertAdmin(who: Who): Promise<void> {
    if (!(await who()).ticketAdmin) throw new TicketsError(ADMIN_ONLY);
}

export async function assertSees(who: Who, channelId: string | null | undefined): Promise<void> {
    if (channelId && !(await who()).canSee(channelId)) throw new TicketsError("You can't see that channel, so you can't pick it.");
}

/** Every new ticket mentions these roles, so whoever sets them must be able to mention them. */
export async function assertMayMention(who: Who, roles: readonly { id: string; mentionable: boolean }[]): Promise<void> {
    const closed = roles.filter((role) => !role.mentionable);
    if (closed.length === 0 || (await who()).mentionEveryone) return;
    const names = closed.map((role) => `<@&${role.id}>`).join(", ");
    throw new TicketsError(`Tickets would mention ${names}. Make it mentionable first, or ask someone with **Mention Everyone**.`);
}

/** What was typed into forms that were refused, by form. */
export type Drafts = Record<string, Record<string, string>>;

/**
 * A modal and what to do with it, with the admin check repeated on submit: time passes while someone types. `submit`
 * refuses by throwing; the form then opens next time with what was typed.
 */
export async function form<S extends { drafts: Drafts }, R>(
    c: HandlerContext<S, R>,
    who: Who,
    key: string,
    spec: ModalSpec,
    submit: (values: Record<string, string>) => Promise<unknown>,
): Promise<void> {
    const draft = c.state.drafts[key];
    // An emptied field stays empty instead of showing the saved value again.
    const fields = draft ? spec.fields.map((f) => ({ ...f, value: draft[f.key] || undefined })) : spec.fields;
    const values = await c.modal({ ...spec, fields });
    if (!values) return;
    c.state.drafts[key] = values;
    await assertAdmin(who);
    await submit(values);
    delete c.state.drafts[key];
}

/** Every click checks Ticket Admin again; something the admin can fix is told to them and the screen stays. */
export function adminOnly<S, R>(who: Who, handlers: Record<string, (c: HandlerContext<S, R>) => HandlerResult<S>>) {
    const wrapped = Object.entries(handlers).map(([key, handler]) => [
        key,
        // biome-ignore lint/suspicious/noConfusingVoidType: mirrors HandlerResult - a handler that only mutates the state returns nothing.
        async (c: HandlerContext<S, R>): Promise<S | void> => {
            try {
                await assertAdmin(who);
                return await handler(c);
            } catch (err) {
                if (!(err instanceof UserFacingError)) throw err;
                await c.notify(err.message);
            }
        },
    ]);
    return Object.fromEntries(wrapped) as typeof handlers;
}
