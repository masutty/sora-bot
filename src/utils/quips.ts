type Quip = {
    text: string;
    funnyLevel: number;
};

const DEFAULT_FUNNY_LEVEL = Number.parseInt(process.env.DEFAULT_QUIP_JOKE_LEVEL ?? "0", 10);

const FAILURE_QUIPS = [
    { text: "Something went wrong.", funnyLevel: 0 },
    { text: "Task failed.", funnyLevel: 0 },
    { text: "Unable to complete the request.", funnyLevel: 0 },
    { text: "An error occurred.", funnyLevel: 0 },
    { text: "That didn’t work.", funnyLevel: 0 },
    { text: "Execution failed.", funnyLevel: 0 },
    { text: "Oops, something broke.", funnyLevel: 1 },
    { text: "I hit a snag.", funnyLevel: 1 },
    { text: "The operation could not be completed.", funnyLevel: 1 },
    { text: "Well... that was unfortunate.", funnyLevel: 1 },
    { text: "The hamsters stopped running.", funnyLevel: 2 },
    { text: "I tripped over a semicolon.", funnyLevel: 2 },
    { text: "The code fought back.", funnyLevel: 2 },
    { text: "Something caught fire internally.", funnyLevel: 2 },
    { text: "Unexpected chaos detected.", funnyLevel: 2 },
    { text: "Catastrophic successn't.", funnyLevel: 3 },
    { text: "Skill issue detected.", funnyLevel: 3 },
    { text: "The spaghetti escaped the container.", funnyLevel: 3 },
    { text: "The gremlins won this round.", funnyLevel: 3 },
    { text: "Have you tried turning reality off and on again?", funnyLevel: 3 },
    { text: "Somewhere, a developer is crying.", funnyLevel: 3 },
    { text: "The vibes were not immaculate.", funnyLevel: 3 },
] as const satisfies readonly Quip[];

/** A random failure text, no jokier than `maxFunnyLevel`. */
export function getFailureQuip(maxFunnyLevel = DEFAULT_FUNNY_LEVEL): string {
    const allowed = FAILURE_QUIPS.filter((q) => q.funnyLevel <= maxFunnyLevel);
    const pool = allowed.length > 0 ? allowed : FAILURE_QUIPS;
    return pool[Math.floor(Math.random() * pool.length)].text;
}
