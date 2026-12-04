import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { type PanelDeps, type PanelStart, panelView } from "./panel.view";

const text = (p: ViewPayload) => JSON.stringify(p.components);

function setup(start: PanelStart = { screen: "home" }, roleCount = 3) {
    const roles = Array.from({ length: roleCount }, (_, i) => ({ roleId: `r${i}`, members: i }));
    const members: Record<string, string[]> = { r0: ["a", "b"] };
    const granted: string[] = ["r1"];
    const calls: unknown[][] = [];
    let holders: string[] = [];
    let backlog = 0;
    const deps: PanelDeps = {
        service: {
            roles: async () => roles,
            members: async (_g, r) => members[r] ?? [],
            holders: async () => holders,
            granted: async () => granted,
            makeVanity: async (_g, _b, r) => `<@&${r}> is now a vanity role.`,
            unmakeVanity: async (_g, _b, r) => void calls.push(["unmake", r]),
            mustManage: async () => {},
            grant: async (input) => {
                calls.push(["grant", input.userIds, input.roleId]);
                return { kind: "done", text: `Granted <@&${input.roleId}> to ${input.userIds.map((u) => `<@${u}>`).join(", ")}.` };
            },
            revoke: async (input) => {
                calls.push(["revoke", input.userIds, input.roleId]);
                return { text: `Revoked <@&${input.roleId}> from <@${input.userIds[0]}>.`, holding: input.userIds };
            },
            takeOff: async (_g, u, r) => {
                calls.push(["takeOff", u, r]);
                return `Took <@&${r}> off <@${u[0]}>.`;
            },
        },
        roleName: (id) => (id === "r2" ? "Sakura pink" : `Role ${id}`),
        memberName: (id) => `name-${id}`,
        post: async () => ({ channelId: "c1" }),
        backlog: () => backlog,
        postIn: async () => null,
        takeOffMany: async (_r, ids, onProgress) => {
            await onProgress(ids.length, ids.length);
            return { failed: 0 };
        },
    };
    const fake = createFakeViewTransport();
    void fake.run(panelView(deps), { guildId: "g", by: "staff", start }, "staff");
    return { fake, calls, setHolders: (h: string[]) => (holders = h), setBacklog: (n: number) => (backlog = n) };
}

test("home lists every vanity role with its count and where the post is", async () => {
    const { fake } = setup();
    await fake.flush();
    const t = text(fake.lastPayload());
    expect(t).toContain("Posted in <#c1>.");
    expect(t).toContain("<@&r1>\\n1 member");
    expect(t).toContain("<@&r2>\\n2 members");
});

test("more than 6 roles page, and search keeps only matching names", async () => {
    const { fake } = setup({ screen: "home" }, 9);
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("1 / 2");
    const ack = fake.modalSubmit("staff");
    fake.modalResult = async () => ({ values: { q: "sakura" }, ack });
    await fake.emit(fake.click("search", "staff"));
    const t = text(fake.lastPayload());
    expect(t).toContain('Matching \\"sakura\\".');
    expect(t).toContain("<@&r2>");
    expect(t).not.toContain("<@&r0>");
});

test("open a role, grant several members at once", async () => {
    const { fake, calls } = setup();
    await fake.flush();
    await fake.emit(fake.click("open:0", "staff"));
    expect(text(fake.lastPayload())).toContain("<@a>, <@b>");
    await fake.emit(fake.click("grant", "staff", ["x", "y"]));
    expect(calls).toContainEqual(["grant", ["x", "y"], "r0"]);
    expect(text(fake.lastPayload())).toContain("Granted <@&r0> to <@x>, <@y>.");
});

test("revoke from a member who has the role on asks, and Take it off removes it", async () => {
    const { fake, calls } = setup();
    await fake.flush();
    await fake.emit(fake.click("open:0", "staff"));
    await fake.emit(fake.click("revoke", "staff", ["a"]));
    expect(text(fake.lastPayload())).toContain("Revoked <@&r0> from <@a>. Do you want to take the role off them too?");
    await fake.emit(fake.click("takeOff", "staff"));
    expect(calls).toContainEqual(["takeOff", ["a"], "r0"]);
    expect(text(fake.lastPayload())).toContain("Took <@&r0> off <@a>.");
    expect(text(fake.lastPayload())).toContain("Remove role");
});

test("remove role with holders asks with an ETA; Remove only keeps the role on them", async () => {
    const { fake, calls, setHolders } = setup();
    setHolders(["a", "b"]);
    await fake.flush();
    await fake.emit(fake.click("open:0", "staff"));
    await fake.emit(fake.click("remove", "staff"));
    expect(text(fake.lastPayload())).toContain("2 members have it on. Do you want to take it off them too? That takes about 3 seconds.");
    await fake.emit(fake.click("removeOnly", "staff"));
    expect(calls).toContainEqual(["unmake", "r0"]);
    expect(text(fake.lastPayload())).toContain("<@&r0> is no longer a vanity role.");
});

test("a member's screen grants and revokes with one click", async () => {
    const { fake, calls } = setup({ screen: "member", userId: "u" });
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("Vanity roles of <@u>");
    await fake.emit(fake.click("toggle:0", "staff"));
    expect(calls).toContainEqual(["grant", ["u"], "r0"]);
    await fake.emit(fake.click("toggle:1", "staff"));
    expect(calls).toContainEqual(["revoke", ["u"], "r1"]);
    expect(text(fake.lastPayload())).toContain("Do you want to take the role off them too?");
});

test("granting a role that isn't a vanity role asks, and Yes makes it one and grants it", async () => {
    const { fake, calls } = setup({ screen: "makeAsk", roleId: "new", userIds: ["u"] });
    await fake.flush();
    expect(text(fake.lastPayload())).toContain("<@&new> isn't a vanity role. Do you want to make it a vanity role?");
    await fake.emit(fake.click("makeYes", "staff"));
    expect(calls).toContainEqual(["grant", ["u"], "new"]);
    expect(text(fake.lastPayload())).toContain("<@&new> is now a vanity role.\\nGranted <@&new> to <@u>.");
});

test("the removal ETA counts the role changes already queued in the server", async () => {
    const { fake, setHolders, setBacklog } = setup();
    setHolders(["a", "b"]);
    setBacklog(10);
    await fake.flush();
    await fake.emit(fake.click("open:0", "staff"));
    await fake.emit(fake.click("remove", "staff"));
    expect(text(fake.lastPayload())).toContain("That takes about 15 seconds.");
});
