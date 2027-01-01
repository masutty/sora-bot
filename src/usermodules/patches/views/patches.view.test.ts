import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import { patchesView } from "./patches.view";

const OWNER = "owner";
const SERVER = "100000000000000001";

async function open() {
    const patched: string[] = [];
    const fake = createFakeViewTransport();
    void fake.run(
        patchesView({
            guildName: (id) => (id === SERVER ? "Target" : null),
            addBadges: async (id) => {
                patched.push(id);
                return ["The Zero"];
            },
            isModuleEnabled: () => true,
        }),
        undefined,
        OWNER,
    );
    await fake.flush();
    const submit = async (data: string) => {
        const ack = fake.modalSubmit(OWNER);
        fake.modalResult = async () => ({ values: { data }, ack });
        await fake.emit(fake.click("apply:apply_default_badgetracker_badges", OWNER));
    };
    return { fake, patched, submit, text: () => JSON.stringify(fake.lastPayload()) };
}

test("lists the patches, asks for the server and shows the result", async () => {
    const t = await open();
    expect(t.text()).toContain("Default badges");
    await t.submit(SERVER);
    expect(t.fake.modals.at(-1)?.spec.fields[0]).toMatchObject({ key: "data", label: "Server ID" });
    expect(t.patched).toEqual([SERVER]);
    expect(t.text()).toContain("Added to **Target**:");
});

test("a refused ID is explained and given back in the form", async () => {
    const t = await open();
    await t.submit("100000000000000002");
    expect(t.fake.notifies.at(-1)?.content).toBe("I'm not in a server with that ID.");
    expect(t.patched).toEqual([]);
    await t.submit(SERVER);
    expect(t.fake.modals.at(-1)?.spec.fields[0]?.value).toBe("100000000000000002");
    expect(t.patched).toEqual([SERVER]);
});
