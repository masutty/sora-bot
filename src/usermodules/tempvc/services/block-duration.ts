import { parseDuration } from "@/utils/duration";
import { settings } from "../settings";
import { TempVcError } from "../types";

/** Seconds of a typed block duration, or null when it isn't one. Refuses more than a year. */
export function blockSeconds(text: string): number | null {
    const seconds = parseDuration(text, "h");
    if (seconds !== null && seconds > settings.maxBlockS)
        throw new TempVcError("A block can last at most 1 year. Leave the duration out to make it permanent.");
    return seconds;
}
