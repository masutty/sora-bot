import { defineCog } from "@/define";
import makeCommand from "./commands/make.command";

export default defineCog({
    name: "make",
    title: "Make",
    description: "Turns images into other things, like GIFs you can favorite.",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    toggle: { default: false },

    commands: [makeCommand],
});
