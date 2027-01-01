export const KINDS = ["welcome", "goodbye"] as const;
export type Kind = (typeof KINDS)[number];
export type Style = "plain" | "container";

export interface MessageConfig {
    kind: Kind;
    enabled: boolean;
    channelId: string | null;
    style: Style;
    /** `null` is the default text. */
    template: string | null;
    /** `null` is the default color; 0 is black. */
    accentColor: number | null;
    showAvatar: boolean;
    imageUrl: string | null;
}

export type MessagePatch = Partial<Omit<MessageConfig, "kind">>;

export type Configs = Record<Kind, MessageConfig>;

/** Who the message is about. */
export interface Person {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string;
}

export interface ServerInfo {
    name: string;
    memberCount: number;
}

export function defaultConfig(kind: Kind): MessageConfig {
    return {
        kind,
        enabled: false,
        channelId: null,
        style: "container",
        template: null,
        accentColor: null,
        showAvatar: true,
        imageUrl: null,
    };
}
