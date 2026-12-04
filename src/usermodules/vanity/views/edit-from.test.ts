import { expect, test } from "bun:test";
import { editFrom } from "./panel.view";

test("when the interaction can't be edited (token expired, not answered yet) the message itself is edited", async () => {
    const edits: unknown[] = [];
    const raw = {
        editReply: async () => {
            throw new Error("Invalid Webhook Token");
        },
        message: { edit: async (p: unknown) => void edits.push(p) },
    };
    await editFrom(raw)({ content: "x" } as never);
    expect(edits).toEqual([{ content: "x" }]);
});
