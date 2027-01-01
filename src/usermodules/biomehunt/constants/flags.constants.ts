import type { FlagName } from "../types";

/**
 * What a flag does, for the flags menu. A flag either has one `description`, or - when the two
 * states need explaining - an `on` and an `off` line (the menu shows both, the confirm only the one
 * that will apply).
 */
export type FlagDescription =
    | { description: string; on?: undefined; off?: undefined }
    | { on: string; off: string; description?: undefined };

/** `title` is what people see: the flag's own key never leaves the code. */
export type FlagDefinition = FlagDescription & { title: string; default: boolean };

/** SINGLE SOURCE OF TRUTH for every guild feature flag - the flags menu reads title/description/default straight from here. */
export const FLAG_DEFINITIONS: Record<FlagName, FlagDefinition> = {
    REPORT_SESSION_ON_END: {
        title: "Session summary",
        description: "Posts a session summary (duration + biome breakdown) in the member's macro channel when their session ends.",
        default: true,
    },
    REPORT_FAKE_FINDS: {
        title: "Fake find notices",
        description: "Posts in the member's macro channel when one of their rare finds is voted fake or denied.",
        default: false,
    },
    PING_ON_QUOTA_MET: {
        title: "Quota notices",
        description: "Posts in the member's macro channel the moment they newly meet a quota role's target.",
        default: false,
    },
    AUTO_DELETE_ENABLED: {
        title: "Auto-delete",
        description: "Auto-deletes inactive members' macro channels. The hours after going inactive are set in `/admin settings`.",
        default: false,
    },
    CLEAR_PROFILE_ON_AUTODELETE: {
        title: "Auto-delete removes everything",
        on: "auto-delete fully wipes the member's data.",
        off: "only the macro channel goes; history, badges and quota status stay, and they get the 'Deleted?!' badge.",
        default: false,
    },
    EXPERIMENT_WEBHOOK_FLOWERS: {
        title: "Flowers",
        on: "macro webhooks get a random Flower name and avatar on setup. Members reroll theirs with `/bh reroll`, which costs Seeds, so it needs Seeds and XP on too. Only the bot owner can reroll someone else's.",
        off: "webhooks keep their plain name; no Flower is assigned or shown.",
        default: false,
    },
    EXPERIMENT_BIOME_ECONOMY: {
        title: "Seeds and XP",
        on: "finding biomes earns Seeds and XP (shown on the profile), and Seeds can be spent (e.g. a paid Flower reroll).",
        off: "biome badges still work, but no Seeds/XP are earned or shown.",
        default: false,
    },
    RARE_COUNT_IN_CHANNEL_NAME: {
        title: "Finds in channel names",
        description:
            "Puts each member's finds in their macro channel name, like `🔥3🌸1・masutty` - for the biomes set to show there. Changes show up within a few minutes.",
        default: false,
    },
    WARN_MACRO_PROBLEMS: {
        title: "Macro problem warnings",
        description:
            "Tells a member in their macro channel when their macro is incompatible or failing: it keeps posting, but no biome or merchant can be read.",
        default: true,
    },
    QUICK_JOIN_BUTTON: {
        title: "Quick Join button",
        description:
            "Adds a Quick Join button to forwards, which opens the server straight in the Roblox app instead of the Roblox website.",
        default: true,
    },
};

export const ALL_FLAGS: FlagName[] = Object.keys(FLAG_DEFINITIONS) as FlagName[];

/** Flags the Flags menu lists. The two auto-delete flags live in Settings -> Auto-delete instead. */
export const MENU_FLAGS: FlagName[] = ALL_FLAGS.filter((flag) => flag !== "AUTO_DELETE_ENABLED" && flag !== "CLEAR_PROFILE_ON_AUTODELETE");
