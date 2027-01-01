import { describe, expect, test } from "bun:test";
import { ChannelType, type Guild, PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { createCategory, createLogChannel, createPanelChannel, createStaffRole, isSetUp } from "./setup.service";

interface Made {
    name: string;
    type?: ChannelType;
    parent?: string;
    permissions?: unknown[];
    mentionable?: boolean;
    permissionOverwrites?: Array<{ id: string; allow?: bigint[]; deny?: bigint[] }>;
}

function fakeGuild(have: bigint, failOn?: string) {
    const made: Made[] = [];
    const deleted: string[] = [];
    const create = async (options: Made) => {
        if (options.name === failOn) throw new Error("boom");
        made.push(options);
        const id = `id-${options.name}`;
        return { id, delete: async () => void deleted.push(id) };
    };
    const guild = {
        id: "g1",
        client: { user: { displayName: "Fence" } },
        members: { me: { id: "bot", permissions: new PermissionsBitField(have) } },
        channels: { create },
        roles: {
            create,
            cache: new Map([
                ["staff", true],
                ["g1", true],
            ]),
        },
    } as unknown as Guild;
    return { guild, made, deleted };
}

const ALL = PermissionsBitField.All;
const overwrite = (made: Made | undefined, id: string) => made?.permissionOverwrites?.find((o) => o.id === id);

describe("creating for the setup", () => {
    test("the category is private and the panel channel is read only and outside it", async () => {
        const { guild, made } = fakeGuild(ALL);
        expect(await createCategory(guild)).toBe("id-Tickets");
        expect(await createPanelChannel(guild)).toBe("id-open-a-ticket");
        expect(overwrite(made[0], "g1")?.deny).toEqual([P.ViewChannel]);
        expect(overwrite(made[0], "bot")?.allow).toContain(P.ViewChannel);
        expect(made[1]?.parent).toBeUndefined();
        expect(overwrite(made[1], "g1")?.deny).toContain(P.SendMessages);
        expect(overwrite(made[1], "g1")?.deny).not.toContain(P.ViewChannel);
        expect(overwrite(made[1], "bot")?.allow).toContain(P.SendMessages);
    });

    test("a missing permission is named and nothing is made", async () => {
        const { guild, made } = fakeGuild(P.ViewChannel | P.SendMessages);
        await expect(createCategory(guild)).rejects.toThrow("Give me the **Manage Channels** permission, or pick one yourself.");
        await expect(createStaffRole(guild)).rejects.toThrow("Give me the **Manage Roles** permission, or pick one yourself.");
        expect(made).toEqual([]);
    });

    test("the staff role has no permissions and is mentionable only when the bot can't ping it otherwise", async () => {
        const full = fakeGuild(ALL);
        await createStaffRole(full.guild);
        expect(full.made[0]).toMatchObject({ name: "Fence: Ticket staff", permissions: [], mentionable: false });
        const limited = fakeGuild(P.ManageRoles);
        await createStaffRole(limited.guild);
        expect(limited.made[0]).toMatchObject({ permissions: [], mentionable: true });
    });

    test("the log channel is private, even when everyone or a deleted role is in the lists", async () => {
        const { guild, made } = fakeGuild(ALL);
        await createLogChannel(guild, ["staff", "g1", "gone"]);
        expect(made[0]?.type).toBe(ChannelType.GuildText);
        expect(made[0]?.permissionOverwrites?.map((o) => o.id)).toEqual(["g1", "bot", "staff"]);
        expect(overwrite(made[0], "g1")?.deny).toEqual([P.ViewChannel]);
        expect(overwrite(made[0], "staff")?.allow).toEqual([P.ViewChannel, P.ReadMessageHistory]);
    });
});

test("a saved row with nothing in it is not set up", () => {
    const empty = { default_category_id: null, log_channel_id: null, admin_role_ids: [], staff_role_ids: [] };
    expect(isSetUp(empty as never, [], [])).toBe(false);
    expect(isSetUp({ ...empty, staff_role_ids: ["r"] } as never, [], [])).toBe(true);
});
