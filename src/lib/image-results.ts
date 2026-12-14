import { sniffImageMime } from './image-mime.js';

/** One entry of `data` in a 9Router `/v1/images/generations` response. */
export type UpstreamImage = {
    b64_json?: unknown;
    url?: unknown;
    mime_type?: unknown;
};

export type DecodedImage = {
    bytes: Buffer;
    contentType: string;
};

const DOWNLOAD_TIMEOUT_MS = 60_000;

function imageMime(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const mime = value.split(';')[0].trim().toLowerCase();
    return mime.startsWith('image/') ? mime : undefined;
}

async function fromUrl(url: string): Promise<{ bytes: Buffer; declared?: string }> {
    const dataUrl = /^data:([^;,]*)[^,]*;base64,(.*)$/is.exec(url);
    if (dataUrl) {
        return { bytes: Buffer.from(dataUrl[2], 'base64'), declared: dataUrl[1] };
    }

    // Some providers return a link to the result instead of its bytes.
    const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`Downloading the generated image failed (HTTP ${response.status}).`);
    }
    return {
        bytes: Buffer.from(await response.arrayBuffer()),
        declared: response.headers.get('content-type') ?? undefined,
    };
}

/**
 * The bytes and type of one result, or undefined for an empty placeholder.
 * The type comes from the bytes first, since an upstream label can be wrong,
 * then from the label, then defaults to PNG.
 */
async function decodeImage(item: UpstreamImage): Promise<DecodedImage | undefined> {
    let bytes: Buffer;
    let declared: string | undefined;
    if (typeof item.b64_json === 'string' && item.b64_json !== '') {
        bytes = Buffer.from(item.b64_json, 'base64');
    } else if (typeof item.url === 'string' && item.url !== '') {
        ({ bytes, declared } = await fromUrl(item.url));
    } else {
        return undefined;
    }

    if (bytes.length === 0) {
        return undefined;
    }
    const contentType =
        sniffImageMime(bytes) ?? imageMime(item.mime_type) ?? imageMime(declared) ?? 'image/png';
    return { bytes, contentType };
}

/** Every image in a response, in order. Throws when none carries data. */
export async function decodeImages(items: UpstreamImage[] | undefined): Promise<DecodedImage[]> {
    const decoded = await Promise.all((items ?? []).map(decodeImage));
    const images = decoded.filter((image): image is DecodedImage => image !== undefined);
    if (images.length === 0) {
        throw new Error('Image response contained no image data.');
    }
    return images;
}
