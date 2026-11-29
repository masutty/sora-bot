import { MessageFlags, TextDisplayBuilder } from "discord.js";
import { NO_PINGS } from "@/utils/format";

/** A private Components V2 reply with one text block, for `reply` and `followUp`. */
export const privateNotice = (text: string) => ({
    components: [new TextDisplayBuilder().setContent(text)],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: NO_PINGS,
});

/** The same text as an edit of a Components V2 message (`update`, `editReply`); Discord rejects the ephemeral flag there. */
export const noticeEdit = (text: string) => ({
    components: [new TextDisplayBuilder().setContent(text)],
    flags: MessageFlags.IsComponentsV2 as number,
    allowedMentions: NO_PINGS,
});
