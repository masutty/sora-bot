import { expect, test } from "bun:test";
import { stripInteractive } from "../view/view-engine";
import { describeFailure } from "./failure";
import { UserFacingError } from "./user-facing-error";

const input = { ref: "abcd1234", userId: "u1", cog: "tickets" };

test("only an unexpected error has an Error ID and the report button", () => {
    const failure = describeFailure(new Error("boom"), input, true);
    expect(failure.kind).toBe("internal");
    expect(failure.text).toContain("Error ID: `abcd1234`");
    expect(failure.text).not.toContain("boom");
    expect(JSON.stringify(failure.components)).toContain("feedback:member:report:abcd1234:u1");
});

test("a user error and a missing permission have neither", () => {
    const user = describeFailure(new UserFacingError("Pick a role."), input, true);
    expect(user).toEqual({ kind: "user", text: "Pick a role.", components: [] });
    for (const code of [50013, 50001]) {
        const failure = describeFailure(Object.assign(new Error("x"), { code }), input, true);
        expect(failure).toMatchObject({ kind: "permission", components: [] });
        expect(failure.text).not.toContain("Error ID");
    }
});

test("no report button while feedback is off, nor for the feedback module itself", () => {
    expect(describeFailure(new Error("x"), input, false).components).toEqual([]);
    expect(describeFailure(new Error("x"), { ...input, cog: "feedback" }, true).components).toEqual([]);
});

test("the report button stays on the final screen of a View, unlike the View's own buttons", () => {
    const { components } = describeFailure(new Error("x"), input, true);
    const row = components[0]?.toJSON() as { type: number; components: { type: number; custom_id: string }[] };
    const own = { type: 2, custom_id: "tickets.menu:abc:save" };
    expect(stripInteractive([{ ...row, components: [own, ...row.components] }] as never)).toEqual([row] as never);
});
