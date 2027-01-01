import type { Kind } from "./types";

export const settings = {
    /** Leaves room for the expanded variables and for the preview inside the menu. */
    maxTemplateLength: 1500,
    maxImageUrlLength: 500,
    previewLength: 1500,
    /** What Discord takes in `content` and in the text of a Components V2 message. */
    maxPlainLength: 2000,
    maxContainerLength: 4000,
    defaultTemplates: {
        welcome: "Welcome {user} to *{server}*!",
        goodbye: "User {user} left from *{server}*.",
    } satisfies Record<Kind, string>,
    defaultColors: { welcome: 0x248046, goodbye: 0xda373c } satisfies Record<Kind, number>,
    /** Name of the channel "Create channel" makes. */
    channelNames: { welcome: "welcome", goodbye: "goodbye" },
} as const;
