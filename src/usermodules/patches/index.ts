import { defineCog } from "@/define";
import patchCommand from "./commands/patch.command";

export default defineCog({
    name: "patches",
    title: "Patches",
    description: "One-time fixes for a single server.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    // No toggle: an owner runs a patch from their own server, whatever that server has on.
    commands: [patchCommand],
});
