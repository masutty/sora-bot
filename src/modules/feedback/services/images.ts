import { settings } from "../settings";
import type { FeedbackImage } from "../types";

export interface Upload {
    url: string;
    size: number;
}

/** Read from the file itself: the type that comes with an upload is only a guess from its name. */
function extensionOf(data: Buffer): string | null {
    if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
    if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
    if (data.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
    if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
    return null;
}

async function fetchFile({ url, size }: Upload, get: typeof fetch): Promise<Buffer | null> {
    try {
        const response = await get(url, { signal: AbortSignal.timeout(settings.imageTimeoutMs) });
        const data = response.ok ? Buffer.from(await response.arrayBuffer()) : null;
        return data && data.length <= size ? data : null;
    } catch {
        return null;
    }
}

/**
 * Downloads the images of a form: Discord's links to them expire. Leaves out what is not an image or
 * passes the size limit, by its declared size and again by what arrived.
 */
export async function downloadImages(uploads: Upload[], get: typeof fetch = fetch): Promise<FeedbackImage[]> {
    let room: number = settings.maxImageBytes;
    const wanted = uploads.slice(0, settings.maxImages).filter(({ size }) => {
        if (size > room) return false;
        room -= size;
        return true;
    });
    const files = await Promise.all(wanted.map((upload) => fetchFile(upload, get)));
    return files.flatMap((data, i) => {
        const extension = data && extensionOf(data);
        // Named here, never by the member.
        return data && extension ? [{ name: `screenshot${i + 1}.${extension}`, data }] : [];
    });
}
