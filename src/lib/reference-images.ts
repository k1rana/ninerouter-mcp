import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { sniffImageMime } from './image-mime.js';
import type { LinkResolver } from './media-output.js';

/** Most references a single `generate_image` call accepts. */
export const MAX_REFERENCE_IMAGES = 10;

/** Keep error messages short when a caller passes a long string by mistake. */
function describe(value: string): string {
    return JSON.stringify(value.length > 80 ? `${value.slice(0, 77)}...` : value);
}

async function inlineFile(filePath: string, original: string): Promise<string> {
    let bytes: Buffer;
    try {
        bytes = await readFile(filePath);
    } catch {
        throw new Error(
            `Reference image ${describe(original)} is not a readable file, an http(s) URL or a data:image URL.`,
        );
    }

    const mime = sniffImageMime(bytes);
    if (!mime) {
        throw new Error(
            `Reference image ${describe(original)} is not a PNG, JPEG, WebP or GIF file.`,
        );
    }
    return `data:${mime};base64,${bytes.toString('base64')}`;
}

/**
 * Turn one reference into the value 9Router expects in `image` / `images`.
 *
 * Local files become data URLs, the form most providers that take
 * references can read. A data:image URL passes through. An http(s) URL passes
 * through too, unless it is a download link this server minted: the provider
 * could not reach that, so the file behind it is inlined instead.
 */
export async function toReferenceImage(value: string, resolveLink?: LinkResolver): Promise<string> {
    const ref = value.trim();

    if (/^data:image\/[^;,]+;base64,/i.test(ref)) {
        return ref;
    }

    if (/^https?:\/\//i.test(ref)) {
        const localPath = resolveLink?.(ref);
        return localPath ? inlineFile(localPath, value) : ref;
    }

    if (/^file:\/\//i.test(ref)) {
        let filePath: string;
        try {
            filePath = fileURLToPath(ref);
        } catch {
            throw new Error(`Reference image ${describe(value)} is not a valid file URL.`);
        }
        return inlineFile(filePath, value);
    }

    return inlineFile(ref, value);
}

/**
 * The request fields for a set of references. One goes out as `image`, the
 * field every 9Router adapter that takes references reads; several go out as
 * `images`, which only the multi-image adapters read.
 */
export function referenceFields(references: string[]): { image?: string; images?: string[] } {
    if (references.length === 0) {
        return {};
    }
    return references.length === 1 ? { image: references[0] } : { images: references };
}
