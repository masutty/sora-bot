import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { roleDanger } from "./member-hierarchy";

const role = (bits: bigint) => ({ id: "r1", permissions: { has: (bit: bigint) => (bits & bit) === bit } });

describe("roleDanger", () => {
    test("a plain role is fine", () => {
        expect(roleDanger(role(P.SendMessages | P.ViewChannel))).toBeNull();
        expect(roleDanger(null)).toBeNull();
    });

    test("Administrator is named alone", () => {
        expect(roleDanger(role(P.Administrator | P.BanMembers))).toBe("⚠️ <@&r1> has Administrator.");
    });

    test("lists every staff permission", () => {
        expect(roleDanger(role(P.ManageRoles | P.BanMembers | P.ManageMessages))).toBe(
            "⚠️ <@&r1> has Manage Roles, Ban Members and Manage Messages.",
        );
    });
});
