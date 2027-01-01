import { Logger } from "@/utils/logging";
import { isKnownBiome, isNormalBiome, normalizeBiomeName } from "../constants/biomes.constants";
import { settings } from "../settings";
import { type BiomeExtraction, type EmbedLike, type ExtractionStep, MacroParser } from "./types";

const logger = new Logger("biomehunt.macro-parsers");

/** Longest biome name, in words, read from macro text - a detection name with more words can't be matched there. */
export const MAX_BIOME_NAME_WORDS = 5;

/**
 * One word of a biome name: letters/digits, with `'`, `’` or `-` allowed between them - so
 * "NULL'S" stays one word (key part `NULLS`) instead of being cut to "NULL", which would match the
 * Null biome.
 */
const BIOME_WORD = String.raw`[\p{L}\p{M}\p{N}_]+(?:['’-][\p{L}\p{M}\p{N}_]+)*`;

/**
 * The `words` group every biome regex captures: 1 to `MAX_BIOME_NAME_WORDS` words. It may run on
 * into unrelated text around the name (e.g. a "Join Server" link on the same line) -
 * `findBiomeInWords` picks the biome out of it.
 */
const BIOME_WORDS_PATTERN = String.raw`(?<words>${BIOME_WORD}(?:\s+${BIOME_WORD}){0,${MAX_BIOME_NAME_WORDS - 1}})`;

/** Matches "Biome Started/Ended - NAME". */
export const DEFAULT_BIOME_REGEX = new RegExp(String.raw`Biome\s+(?<event>Started|Ended)\b[^\p{L}\p{N}]*` + BIOME_WORDS_PATTERN, "iu");

/**
 * Matches "NAME Biome Started/Ended" - the biome name comes before the anchor, not after. The name starts
 * where a word does: trying again from every letter of a word finds nothing new, and takes time that grows
 * with the square of its length.
 */
export const NAME_FIRST_BIOME_REGEX = new RegExp(
    String.raw`(?<![\p{L}\p{M}\p{N}_]['’-]?)` + BIOME_WORDS_PATTERN + String.raw`\s+Biome\s+(?<event>Started|Ended)\b`,
    "iu",
);

const DEFAULT_THUMBNAIL_REGEX = /\/([A-Z_]+)\.png$/i;

const DEFAULT_ROBLOX_LINK_REGEX = /https?:\/\/(?:www\.)?roblox\.com\/[^\s)\]"'<>]+/i;

/**
 * The longest known biome the words start with - or end with, when the name comes before the
 * "Biome Started" anchor (J.Jaram) - so a 3+ word name like "The Radiant Forest" matches and text
 * on the far side of it doesn't get in the way. Anchored on purpose: a word in the middle never
 * matches alone, so "The Hell Gate" isn't read as Hell.
 */
function findBiomeInWords(words: string[], fromEnd: boolean): string | null {
    for (let length = words.length; length >= 1; length--) {
        const span = fromEnd ? words.slice(words.length - length) : words.slice(0, length);
        const candidate = normalizeBiomeName(span.join(" "));
        if (isKnownBiome(candidate) || isNormalBiome(candidate)) return candidate;
    }
    return null;
}

function stripMarkdown(text: string): string {
    return text
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_~`>#]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export interface MacroParserRegexes {
    /**
     * Must expose two named groups: `event` (Started|Ended) and `words` (the alphanumeric
     * tokens around the biome name - build it from `BIOME_WORDS_PATTERN`). The relative order of `words` and "Biome
     * Started/Ended" in the string is up to the macro's format - e.g. JJaram reports
     * "NAME Biome Started/Ended" instead of the common "Biome Started/Ended - NAME".
     * A macro that uses more than one format passes a list - the first that finds a known biome in a text wins.
     */
    biomeRegex?: RegExp | RegExp[];
    thumbnailRegex?: RegExp;
    robloxLinkRegex?: RegExp;
}

/**
 * The behavior verified against real sample payloads at implementation time: the
 * `Biome Started|Ended - NAME` string appears in either the title or the description
 * (position varies by macro), and the private server link is either plain text in the
 * embed or a Link button. Most macros follow this, so they extend this class unmodified -
 * a macro with a different format (e.g. a reordered biome pattern) passes its own patterns
 * to the constructor instead, or overrides `extractBiome`/`extractServerLink` entirely if
 * the format differs more fundamentally.
 */
export class DefaultMacroParser extends MacroParser {
    protected readonly biomeRegexes: RegExp[];
    protected readonly thumbnailRegex: RegExp;
    protected readonly robloxLinkRegex: RegExp;

    constructor(id: string, regexes?: MacroParserRegexes) {
        super(id);
        this.biomeRegexes = [regexes?.biomeRegex ?? DEFAULT_BIOME_REGEX].flat();
        this.thumbnailRegex = regexes?.thumbnailRegex ?? DEFAULT_THUMBNAIL_REGEX;
        this.robloxLinkRegex = regexes?.robloxLinkRegex ?? DEFAULT_ROBLOX_LINK_REGEX;
    }

    extractBiome(embed: EmbedLike, steps?: ExtractionStep[]): BiomeExtraction {
        const candidates = [
            { source: "title", text: embed.title },
            { source: "description", text: embed.description },
            ...(embed.fields?.map((f, i) => ({ source: `field ${i + 1}`, text: f.value })) ?? []),
        ];

        logger.verbose(`Parsing embed (${candidates.length} candidate(s))`);

        for (const { source, text } of candidates) {
            if (!text) continue;

            logger.verbose(`Candidate: ${JSON.stringify(text)}`);

            const cleaned = stripMarkdown(text);
            logger.verbose(`Cleaned: ${JSON.stringify(cleaned)}`);

            let unknownName: string | null = null;
            for (const regex of this.biomeRegexes) {
                const match = cleaned.match(regex);
                if (!match?.groups) continue;

                logger.verbose(`Regex matched: ${JSON.stringify(match)}`);

                const eventType: "started" | "ended" = match.groups.event.toLowerCase() === "started" ? "started" : "ended";
                const words = match.groups.words.trim().split(/\s+/);

                // The name sits right after the anchor ("Biome Started - NAME"), unless the regex puts it first ("NAME Biome Started").
                const nameBeforeAnchor = match[0].startsWith(match.groups.words);
                const biome = findBiomeInWords(words, nameBeforeAnchor);
                if (biome) {
                    steps?.push({ source, text, outcome: "matched", biome, eventType });
                    logger.verbose(`Matched biome "${biome}" (${eventType})`);
                    return { biome, eventType };
                }
                unknownName ??= normalizeBiomeName(words.join(" "));
            }

            if (unknownName !== null) {
                steps?.push({ source, text, outcome: "unknown-biome", biome: unknownName });
                logger.warn(`Unknown biome: ${unknownName.slice(0, settings.macroLog.maxChars)}`);
                return { biome: null, eventType: null };
            }
            steps?.push({ source, text, outcome: "no-match" });
            logger.verbose("No regex match.");
        }

        // fallback → thumbnail
        logger.verbose("Falling back to thumbnail.");

        const thumb = embed.thumbnail?.url;
        if (thumb) {
            logger.verbose(`Thumbnail URL: ${thumb}`);

            const match = thumb.match(this.thumbnailRegex);
            if (match) {
                const biome = normalizeBiomeName(match[1]);
                logger.verbose(`Thumbnail resolved biome "${biome}"`);

                if (isKnownBiome(biome)) {
                    steps?.push({ source: "thumbnail", text: thumb, outcome: "matched", biome, eventType: null });
                    logger.verbose(`Matched biome "${biome}" from thumbnail`);
                    return { biome, eventType: null };
                }

                steps?.push({ source: "thumbnail", text: thumb, outcome: "unknown-biome", biome });
                logger.warn(`Unknown biome "${biome.slice(0, settings.macroLog.maxChars)}" from thumbnail`);
            } else {
                steps?.push({ source: "thumbnail", text: thumb, outcome: "no-match" });
                logger.verbose("Thumbnail regex did not match.");
            }
        } else {
            logger.verbose("No thumbnail present.");
        }

        logger.verbose("Failed to extract biome.");
        return { biome: null, eventType: null };
    }

    /**
     * Most macros put the Roblox private server join link as plain text somewhere in the
     * embed (title/description/a field) - searched on the RAW text, not the markdown-stripped
     * version, since stripMarkdown collapses `[label](url)` down to just `label`. Some macros
     * (e.g. Multiscope) instead attach it as a separate Link button, checked as a fallback.
     */
    extractServerLink(embed: EmbedLike, components?: ReadonlyArray<unknown>): string | null {
        const candidates = [embed.title, embed.description, ...(embed.fields?.map((f) => f.value) ?? [])];

        for (const text of candidates) {
            if (!text) continue;
            const match = text.match(this.robloxLinkRegex);
            if (match) return match[0];
        }

        for (const row of components ?? []) {
            const buttons = (row as { components?: ReadonlyArray<{ url?: string | null }> })?.components ?? [];
            for (const c of buttons) {
                const match = c.url?.match(this.robloxLinkRegex);
                if (match) return match[0];
            }
        }

        return null;
    }
}
