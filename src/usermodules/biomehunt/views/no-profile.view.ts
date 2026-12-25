import { EmbedFormatter } from "@/utils/format";

/** For a member who opens something of their own before `/bh setup`. Says what the bot is for: not everyone here hunts. */
export const NO_PROFILE = [
    "**You don't have a hunting profile yet**",
    "It shows the biomes your Sol's RNG macro finds and how long you macro.",
    "",
    "If you use a macro, run `/bh setup` to get your own channel and webhook.",
].join("\n");

export const noProfileReply = () => EmbedFormatter.info(NO_PROFILE);
