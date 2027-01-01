/** The file is bigger than the caller takes. */
export class DownloadTooBigError extends Error {}

/** Downloads a file, giving up after `timeoutMs` in total and as soon as it passes `maxBytes`, whatever size it claims. Throws on any failure. */
export async function downloadBytes(url: string, limits: { maxBytes: number; timeoutMs: number }): Promise<Uint8Array> {
    const response = await fetch(url, { signal: AbortSignal.timeout(limits.timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limits.maxBytes) {
            await reader.cancel().catch(() => {});
            throw new DownloadTooBigError(`The file is over ${limits.maxBytes} bytes`);
        }
        chunks.push(value);
    }
    return new Uint8Array(Buffer.concat(chunks));
}
