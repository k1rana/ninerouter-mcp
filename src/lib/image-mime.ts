/** Identify PNG, JPEG, GIF and WebP by their leading bytes. */
export function sniffImageMime(bytes: Buffer): string | undefined {
    if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47) {
        return 'image/png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
    }
    if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) {
        return 'image/gif';
    }
    if (
        bytes.length >= 12 &&
        bytes.toString('latin1', 0, 4) === 'RIFF' &&
        bytes.toString('latin1', 8, 12) === 'WEBP'
    ) {
        return 'image/webp';
    }
    return undefined;
}
