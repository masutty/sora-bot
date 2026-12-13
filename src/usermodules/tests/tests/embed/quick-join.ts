import { MessageFlags, TextDisplayBuilder } from "discord.js";
import { CASUAL_VOTE_PREFIX } from "@/usermodules/biomehunt/services/casual-vote.service";
import { VoteStatus } from "@/usermodules/biomehunt/types";
import { buildForwardContainer, type ForwardContainerParams } from "@/usermodules/biomehunt/views/forward-post.view";
import { buildMirrorContainer, type MirrorParams } from "@/usermodules/biomehunt/views/network-mirror.view";
import { NO_PINGS } from "@/utils/format";
import type { TestCase, TestPayload } from "../../registry";

// Fake ids: the vote buttons are real customIds, so a click gets the normal "no vote with that id" answer.
const SHARE_LINK = "https://www.roblox.com/share?code=fc55e7f199626045aa817146870ad4a0&type=Server";
const PRIVATE_LINK = "https://www.roblox.com/games/15532962292/Sols-RNG?privateServerLinkCode=12345678901234567890";
const FAKE_JUMP_LINK = "https://discord.com/channels/0/0/0";

const forward: ForwardContainerParams = {
    biome: "HEAVEN",
    roleId: null,
    serverLink: SHARE_LINK,
    jumpLink: FAKE_JUMP_LINK,
    findCount: 3,
    serverFindCount: 41,
    sentAt: new Date(),
};

const casualVote = { voteId: "preview1", status: VoteStatus.OPEN, tally: { real: 2, fake: 0 }, prefix: CASUAL_VOTE_PREFIX, hideId: true };

const mirror: MirrorParams = {
    post: {
        id: "preview3",
        biome: "GLITCHED",
        origin_name: "Some Server",
        origin_icon_url: null,
        invite_url: "https://discord.gg/discord-developers",
        server_link: SHARE_LINK,
    },
    roleId: null,
    vote: { status: "open" },
};

/** One page per case: the flag off for reference, then the flag on for each card that gets the button. */
const PAGES: Array<{ label: string; card: () => ReturnType<typeof buildForwardContainer> }> = [
    { label: "Flag off", card: () => buildForwardContainer({ ...forward, vote: casualVote }) },
    { label: "Flag on", card: () => buildForwardContainer({ ...forward, vote: casualVote, quickJoin: true }) },
    {
        label: "Flag on, rare biome with an open vote",
        card: () =>
            buildForwardContainer({
                ...forward,
                biome: "GLITCHED",
                vote: { voteId: "preview2", status: VoteStatus.OPEN, tally: { real: 3, fake: 1 } },
                quickJoin: true,
            }),
    },
    {
        label: "Flag on, private server link, no vote",
        card: () => buildForwardContainer({ ...forward, serverLink: PRIVATE_LINK, quickJoin: true }),
    },
    { label: "Flag on, Network Mirror", card: () => buildMirrorContainer({ ...mirror, quickJoin: true }) },
];

export default {
    description: "The forward and Network Mirror cards with the QUICK_JOIN_BUTTON flag off and on.",
    pages(): TestPayload[] {
        return PAGES.map(({ label, card }) => ({
            flags: MessageFlags.IsComponentsV2,
            components: [new TextDisplayBuilder().setContent(`-# ${label}`), card()],
            allowedMentions: NO_PINGS,
        }));
    },
} satisfies TestCase;
