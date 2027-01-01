import type { ModalSubmitInteraction } from "discord.js";

interface Wait {
    userId: string;
    settle(submit: ModalSubmitInteraction | null): void;
}

/**
 * The forms someone is waiting for, by customId. One map instead of `awaitModalSubmit`: a listener per
 * open form would stay for the whole wait after the form was dismissed, and the router has to know
 * whether a submit still has somebody waiting for it.
 */
const waits = new Map<string, Wait>();

/**
 * Waits for the submit of a form that was just shown. `null` once `timeoutMs` passed or `signal` aborted:
 * a submit that still arrives is answered by the router with the typed text. Start the wait before
 * any other work. `customId` must be unique to this showing of the form.
 */
export function waitForModal(
    customId: string,
    userId: string,
    timeoutMs: number,
    signal?: AbortSignal,
): Promise<ModalSubmitInteraction | null> {
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
        const cancel = () => settle(null);
        const settle = (submit: ModalSubmitInteraction | null) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            waits.delete(customId);
            resolve(submit);
        };
        const timer = setTimeout(cancel, timeoutMs);
        timer.unref?.();
        signal?.addEventListener("abort", cancel, { once: true });
        waits.set(customId, { userId, settle });
    });
}

/** Hands a submit to whoever waits for it. False when nobody does. */
export function deliverModal(submit: ModalSubmitInteraction): boolean {
    const wait = waits.get(submit.customId);
    if (!wait || wait.userId !== submit.user.id) return false;
    wait.settle(submit);
    return true;
}
