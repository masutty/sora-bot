import { afterEach, beforeEach, expect, test } from "bun:test";
import { PermissionsBitField } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { createFakeViewTransport } from "@/define";
import type { ShopDeps } from "../services/shop.service";
import { cacheStaffRoles } from "../services/staff.service";
import { VoteStatus } from "../types";
import { guideFor } from "../views/onboarding.open";
import { purchaseCardView } from "../views/shop-purchase.view";
import { biomeVoteComponent } from "./biome-vote.component";
import { pauseNoticeComponent } from "./pause-notice.component";
import { shopManageComponent } from "./shop-manage.component";
import { welcomeComponent } from "./welcome.component";

const client = {} as BotClient;
beforeEach(() => cacheStaffRoles([{ guild_id: "g", role_id: "m", level: "mod" }]));
afterEach(() => cacheStaffRoles([]));

/** A click from someone with these roles and no Administrator. */
function click(roles: string[]) {
    const said: unknown[] = [];
    const say = async (p: unknown) => void said.push(p);
    const interaction = {
        isButton: () => true,
        guildId: "g",
        guild: { id: "g" },
        user: { id: "u" },
        member: { roles },
        memberPermissions: new PermissionsBitField(),
        message: { id: "msg" },
        deferUpdate: async () => {},
        reply: say,
        followUp: say,
        update: say,
    };
    return { interaction: interaction as never, said };
}

test("a moderator's vote click decides; anyone else's is a ballot", async () => {
    const calls: string[] = [];
    const component = biomeVoteComponent({
        castBallot: async () => {
            calls.push("ballot");
            return { kind: "ok" };
        },
        adminDecide: async () => {
            calls.push("decide");
            return { kind: "ok", status: VoteStatus.ADMIN_CONFIRMED };
        },
        ownerIds: () => [],
    });
    await component.handle(click(["m"]).interaction, ["v", "real"], client);
    await component.handle(click(["x"]).interaction, ["v", "real"], client);
    expect(calls).toEqual(["decide", "ballot"]);
});

test("a moderator can cancel a pause", async () => {
    const asked: number[] = [];
    const component = pauseNoticeComponent({
        cancelPause: async (id: number) => {
            asked.push(id);
            return null;
        },
    } as never);
    await component.handle(click(["m"]).interaction, ["7", "cancel"], client);
    await component.handle(click(["x"]).interaction, ["8", "cancel"], client);
    expect(asked).toEqual([7]);
});

test("a moderator can't manage purchases or use the welcome buttons", async () => {
    const manage = click(["m"]);
    await shopManageComponent({} as ShopDeps).handle(manage.interaction, ["K7Q2MX"], client);
    expect(JSON.stringify(manage.said)).toContain("Only admins");
    const welcome = click(["m"]);
    await welcomeComponent().handle(welcome.interaction, ["setup"], client);
    expect(JSON.stringify(welcome.said)).toContain("Only administrators");

    const purchase = {
        code: "K7Q2MX",
        kind: "manual",
        status: "pending",
        created_at: new Date(),
        buyer_discord_id: "b",
        item_name: "x",
        price: 1,
    };
    const fake = createFakeViewTransport();
    void fake.run(
        purchaseCardView({ getPurchaseByCode: async () => purchase } as never),
        { guildId: "g", code: "K7Q2MX", fromMenu: false },
        "u",
    );
    await fake.flush();
    await fake.emit({ ...fake.click("deliver", "u"), raw: click(["m"]).interaction });
    expect(fake.notifies.at(-1)?.content).toContain("Only admins");
});

test("an open guide checks access again on every menu", async () => {
    let roles = ["m"];
    const guild = {
        id: "g",
        members: {
            fetch: async () => ({
                guild: { id: "g" },
                permissions: new PermissionsBitField(),
                roles: { cache: new Map(roles.map((r) => [r, {}])) },
            }),
        },
    };
    const fake = createFakeViewTransport();
    void fake.run(guideFor(client, guild as never), { level: "admin" }, "u");
    await fake.flush();
    await fake.emit(fake.click("menu:setup", "u"));
    expect(fake.notifies).toHaveLength(1);
    roles = [];
    await fake.emit(fake.click("tab:mod", "u"));
    await fake.emit(fake.click("menu:review", "u"));
    expect(fake.notifies).toHaveLength(2);
    expect(fake.notifies.at(-1)?.content).toContain("no longer have access");
});
