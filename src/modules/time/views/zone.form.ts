import { ComponentType, TextInputStyle } from "discord.js";
import type { ModalSpec } from "@/define";
import { TIME_PREFIX } from "../constants/ids.constants";

export const ZONE_FIELD = "zone";
export const UNKNOWN_ZONE = "I don't know that place. Try a big city near you, or an offset like `UTC-3`.";

/** Shared by the preferences and by the commands that need a time zone first. */
export const ZONE_FORM = {
    title: "Your time zone",
    fields: [{ key: ZONE_FIELD, label: "City or UTC offset", placeholder: "Sao Paulo, or UTC-3", maxLength: 40 }],
} satisfies ModalSpec;

/** The same form for a persistent button or a command, answered by the component of this cog. */
export const zoneModal = () => ({
    custom_id: `${TIME_PREFIX}:zone`,
    title: ZONE_FORM.title,
    components: ZONE_FORM.fields.map((f) => ({
        type: ComponentType.Label as const,
        label: f.label,
        component: {
            type: ComponentType.TextInput as const,
            custom_id: f.key,
            style: TextInputStyle.Short as const,
            placeholder: f.placeholder,
            max_length: f.maxLength,
        },
    })),
});
