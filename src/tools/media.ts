import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import {
    createFileBlob,
    fileNameFromPath,
    type NinerouterConfig,
    requestBinary,
    requestJson,
    requestMultipartText,
} from '../ninerouter-client.js';
import { tryModelsWithFallback, toPrettyJson } from '../lib/common.js';
import {
    LOCAL_RUNTIME,
    type MediaDelivery,
    type MediaRuntime,
    resolveMediaDelivery,
} from '../lib/media-output.js';
import {
    MAX_REFERENCE_IMAGES,
    referenceFields,
    toReferenceImage,
} from '../lib/reference-images.js';
import { decodeImages } from '../lib/image-results.js';

function defaultOutputPath(prefix: string, ext: string): string {
    const safe =
        prefix
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40) || 'output';
    return path.join(os.tmpdir(), `ninerouter-${safe}-${Date.now()}${ext}`);
}

/** `out.png` -> `out-2.png`, used when one call writes several files. */
function withSuffix(filePath: string, suffix: string): string {
    if (!suffix) return filePath;
    const ext = path.extname(filePath);
    return `${filePath.slice(0, filePath.length - ext.length)}${suffix}${ext}`;
}

function extFromContentType(contentType: string | null, fallback: string): string {
    if (!contentType) return fallback;
    const map: Record<string, string> = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'image/svg+xml': '.svg',
        'audio/mpeg': '.mp3',
        'audio/mp3': '.mp3',
        'audio/wav': '.wav',
        'audio/x-wav': '.wav',
        'audio/ogg': '.ogg',
        'audio/webm': '.webm',
        'audio/flac': '.flac',
        'audio/aac': '.aac',
    };
    return map[contentType.split(';')[0].trim().toLowerCase()] ?? fallback;
}

const RETURN_MODES = ['auto', 'path', 'inline'] as const;

function returnParam() {
    return z
        .enum(RETURN_MODES)
        .optional()
        .default('auto')
        .describe(
            'How the bytes reach you. `auto` returns a content block under stdio and a signed download URL under HTTP; `inline` forces the content block; `path` returns the server-side path alone.',
        );
}

/** The fields a media tool reads off its handler context. */
type ToolContext = { sessionId?: string; http?: { req?: Request } };

type MediaFile = {
    data: string;
    filePath: string;
    bytes: number;
    contentType: string;
};

/**
 * Hand back written files as content blocks, signed download URLs, or paths
 * alone. A URL replaces `outputPath` because the client is on another host
 * and cannot open a path the server wrote. One file keeps the flat
 * `{ bytes, contentType, outputPath | url }` shape; several come back as
 * `{ files: [...] }` in the same order as the content blocks.
 */
async function mediaResult(input: {
    runtime: MediaRuntime;
    delivery: MediaDelivery;
    blockType: 'image' | 'audio';
    files: MediaFile[];
    ctx: ToolContext | undefined;
}): Promise<CallToolResult> {
    const content: CallToolResult['content'] = [];
    const details = input.files.map((file) => {
        if (input.delivery.inline) {
            content.push({ type: input.blockType, data: file.data, mimeType: file.contentType });
        }

        const detail: Record<string, unknown> = {
            bytes: file.bytes,
            contentType: file.contentType,
        };
        if (input.delivery.url && input.runtime.expose) {
            const exposed = input.runtime.expose({
                path: file.filePath,
                contentType: file.contentType,
                fileName: path.basename(file.filePath),
                sessionId: input.ctx?.sessionId,
                request: input.ctx?.http?.req,
            });
            detail.url = exposed.location;
            if (exposed.expiresAt !== undefined) {
                detail.urlExpiresAt = new Date(exposed.expiresAt).toISOString();
            }
        } else {
            detail.outputPath = file.filePath;
        }
        return detail;
    });

    const summary = details.length === 1 ? details[0] : { files: details };
    content.push({ type: 'text', text: toPrettyJson(summary) });
    return { content };
}

export function registerMediaTools(
    server: McpServer,
    config: NinerouterConfig,
    runtime: MediaRuntime = LOCAL_RUNTIME,
): void {
    server.registerTool(
        'generate_image',
        {
            description:
                "Generate an image from a text prompt, optionally guided by reference images in `images`. Writes the file, then hands it back per `return`: a base64 content block under stdio (plus `{ outputPath, bytes, contentType }`), or a signed, time-limited download URL under HTTP. Omit `outputPath` to write to a temp file named after the prompt, with the extension of the image's actual format. With several images, the second and later files get a -2, -3 suffix.",
            inputSchema: z.object({
                prompt: z.string().min(1).describe('Image prompt.'),
                model: z
                    .string()
                    .optional()
                    .describe(
                        'Image model id, for example gemini/gemini-3-pro-image-preview or openai/dall-e-3. Omit it to use the configured default_models.generate_image chain.',
                    ),
                provider: z
                    .string()
                    .optional()
                    .describe(
                        'Alias for `model`. Omit it to use the configured default_models.generate_image chain.',
                    ),
                images: z
                    .array(z.string().min(1))
                    .max(MAX_REFERENCE_IMAGES)
                    .optional()
                    .describe(
                        'Reference images to edit or draw from. Each entry is a local file path or file:// URL (read on the server, sent inline), a data:image URL, or an http(s) URL (sent as is; some providers cannot fetch URLs, so prefer a file). PNG, JPEG, WebP or GIF. A download URL this server returned earlier is read from disk. Some models read a single reference, so pass one image to those; models without reference support ignore them.',
                    ),
                n: z
                    .number()
                    .int()
                    .positive()
                    .max(10)
                    .optional()
                    .default(1)
                    .describe(
                        'Number of images. Each is written to its own file; the second and later get a -2, -3 suffix.',
                    ),
                size: z
                    .string()
                    .optional()
                    .describe(
                        'Image size, passed to the provider as is, for example 1024x1024 or 1536x1024. gpt-image models also take auto. Omit it to use the provider default.',
                    ),
                quality: z
                    .string()
                    .optional()
                    .describe(
                        'Quality level, passed to the provider as is: low, medium, high or auto for gpt-image models, standard or hd for dall-e-3. Omit it to use the provider default.',
                    ),
                background: z
                    .string()
                    .optional()
                    .describe(
                        'Background, passed as is: transparent, opaque or auto on gpt-image models. Transparent needs png or webp output.',
                    ),
                outputFormat: z
                    .string()
                    .optional()
                    .describe(
                        'Image format to ask the provider for, passed as is: png, jpeg or webp on the models that support it. The written file follows the format that actually comes back.',
                    ),
                style: z
                    .string()
                    .optional()
                    .describe(
                        'Style, passed as is: vivid or natural for dall-e-3, a style preset name for Stability models.',
                    ),
                negativePrompt: z
                    .string()
                    .optional()
                    .describe(
                        'What the image should leave out, on models that accept a negative prompt.',
                    ),
                seed: z
                    .number()
                    .int()
                    .nonnegative()
                    .optional()
                    .describe('Seed for repeatable results, on models that accept one.'),
                resolution: z
                    .string()
                    .optional()
                    .describe(
                        'Output resolution tier, for example 1k, 2k or 4k, on models that offer tiers.',
                    ),
                imageDetail: z
                    .string()
                    .optional()
                    .describe(
                        'How closely the model reads the reference images: low, high or auto. Only used with `images`, on gpt-image models.',
                    ),
                outputPath: z
                    .string()
                    .optional()
                    .describe(
                        "Where to write the image. Default: temp dir, extension from the image's actual format.",
                    ),
                return: returnParam(),
            }),
        },
        async (
            {
                prompt,
                model,
                provider,
                images,
                n,
                size,
                quality,
                background,
                outputFormat,
                style,
                negativePrompt,
                seed,
                resolution,
                imageDetail,
                outputPath,
                return: returnMode,
            },
            ctx,
        ) => {
            const userModel = model ?? provider;
            const defaultModels = config.defaultModels?.generateImage ?? [];
            const modelsToTry = userModel ? [userModel] : defaultModels;

            if (modelsToTry.length === 0) {
                throw new Error(
                    'No model specified and no default_models.generate_image configured.',
                );
            }

            // Read the references once, before the fallback loop tries each model.
            const references = await Promise.all(
                (images ?? []).map((ref) => toReferenceImage(ref, runtime.resolveLink)),
            );

            const fetchImages = async (selectedModel: string) => {
                // Unset fields drop out of the JSON body, so each provider keeps its default.
                const payload = (await requestJson(config, '/v1/images/generations', {
                    model: selectedModel,
                    prompt,
                    n,
                    size,
                    quality,
                    background,
                    output_format: outputFormat,
                    style,
                    negative_prompt: negativePrompt,
                    seed,
                    resolution,
                    image_detail: imageDetail,
                    response_format: 'b64_json',
                    ...referenceFields(references),
                })) as { data?: Parameters<typeof decodeImages>[0] };

                return decodeImages(payload.data);
            };

            const results = await tryModelsWithFallback(modelsToTry, fetchImages);

            // One timestamped stem for the whole call, so the files sort together.
            const stem = outputPath ? undefined : defaultOutputPath(prompt, '');
            const files = await Promise.all(
                results.map(async (image, index) => {
                    const suffix = index === 0 ? '' : `-${index + 1}`;
                    const filePath = outputPath
                        ? withSuffix(outputPath, suffix)
                        : `${stem}${suffix}${extFromContentType(image.contentType, '.png')}`;
                    await writeFile(filePath, image.bytes);
                    return {
                        data: image.bytes.toString('base64'),
                        filePath,
                        bytes: image.bytes.length,
                        contentType: image.contentType,
                    };
                }),
            );

            return await mediaResult({
                runtime,
                delivery: resolveMediaDelivery(returnMode, runtime),
                blockType: 'image',
                files,
                ctx,
            });
        },
    );

    server.registerTool(
        'text_to_speech',
        {
            description:
                'Convert text to speech. Writes the audio file, then hands it back per `return`: a base64 audio content block under stdio (plus `{ outputPath, bytes, contentType }`), or a signed, time-limited download URL under HTTP. Omit `outputPath` to write to a temp file as .mp3; pass a path to control location.',
            inputSchema: z.object({
                input: z.string().min(1).describe('Text to synthesize.'),
                model: z
                    .string()
                    .optional()
                    .describe(
                        'TTS model or voice id, for example openai/tts-1 or edge-tts/vi-VN-HoaiMyNeural. Omit it to use the configured default_models.text_to_speech chain.',
                    ),
                provider: z
                    .string()
                    .optional()
                    .describe(
                        'Alias for `model`. Omit it to use the configured default_models.text_to_speech chain.',
                    ),
                outputPath: z
                    .string()
                    .optional()
                    .describe(
                        'Where to write the audio. Default: temp dir, extension derived from upstream content-type (.mp3 default).',
                    ),
                return: returnParam(),
            }),
        },
        async ({ input, model, provider, outputPath, return: returnMode }, ctx) => {
            const userModel = model ?? provider;
            const defaultModels = config.defaultModels?.textToSpeech ?? [];
            const modelsToTry = userModel ? [userModel] : defaultModels;

            if (modelsToTry.length === 0) {
                throw new Error(
                    'No model specified and no default_models.text_to_speech configured.',
                );
            }

            const fetchAudio = async (selectedModel: string) => {
                const binary = await requestBinary(
                    config,
                    '/v1/audio/speech',
                    { model: selectedModel, input },
                    { response_format: 'mp3' },
                );
                return {
                    bytes: Buffer.from(binary.base64, 'base64'),
                    contentType: binary.contentType ?? 'audio/mpeg',
                    b64: binary.base64,
                };
            };

            const result = await tryModelsWithFallback(modelsToTry, fetchAudio);
            const ext = extFromContentType(result.contentType, '.mp3');
            const resolvedPath = outputPath ?? defaultOutputPath(input, ext);
            await writeFile(resolvedPath, result.bytes);
            return await mediaResult({
                runtime,
                delivery: resolveMediaDelivery(returnMode, runtime),
                blockType: 'audio',
                files: [
                    {
                        data: result.b64,
                        filePath: resolvedPath,
                        bytes: result.bytes.length,
                        contentType: result.contentType,
                    },
                ],
                ctx,
            });
        },
    );

    server.registerTool(
        'speech_to_text',
        {
            description:
                'Transcribe audio. Provide exactly one of `audioPath` (local file) or `audioBase64` (base64 payload); both are sent as multipart upload. `responseFormat` selects the output shape (`json`, `text`, `verbose_json`, `srt`, `vtt`). Leave `model` unset to use the configured `default_models.speech_to_text` fallback chain; set it only to force a transcriber (e.g. `openai/whisper-1`, `groq/whisper-large-v3-turbo`).',
            inputSchema: z
                .object({
                    model: z
                        .string()
                        .optional()
                        .describe(
                            'STT model id, for example openai/whisper-1 or groq/whisper-large-v3-turbo. Omit it to use the configured default_models.speech_to_text chain.',
                        ),
                    provider: z
                        .string()
                        .optional()
                        .describe(
                            'Alias for `model`. Omit it to use the configured default_models.speech_to_text chain.',
                        ),
                    audioPath: z.string().optional().describe('Local path to an audio file.'),
                    audioBase64: z.string().optional().describe('Base64-encoded audio payload.'),
                    fileName: z
                        .string()
                        .optional()
                        .describe('File name to use when uploading a base64 payload.'),
                    language: z
                        .string()
                        .optional()
                        .describe('Optional ISO-639-1 language code, for example en or vi.'),
                    prompt: z.string().optional(),
                    responseFormat: z
                        .enum(['json', 'text', 'verbose_json', 'srt', 'vtt'])
                        .optional()
                        .default('json'),
                    temperature: z.number().min(0).max(1).optional(),
                })
                .refine((value) => Boolean(value.audioPath || value.audioBase64), {
                    message: 'Provide audioPath or audioBase64.',
                }),
        },
        async ({
            model,
            provider,
            audioPath,
            audioBase64,
            fileName,
            language,
            prompt,
            responseFormat,
            temperature,
        }) => {
            const userModel = model ?? provider;
            const defaultModels = config.defaultModels?.speechToText ?? [];
            const modelsToTry = userModel ? [userModel] : defaultModels;

            if (modelsToTry.length === 0) {
                throw new Error(
                    'No model specified and no default_models.speech_to_text configured.',
                );
            }

            const payload = await tryModelsWithFallback(modelsToTry, async (selectedModel) => {
                const formData = new FormData();
                formData.append('model', selectedModel);

                if (audioPath) {
                    const blob = await createFileBlob(audioPath);
                    formData.append('file', blob, fileName ?? fileNameFromPath(audioPath));
                } else if (audioBase64) {
                    const blob = new Blob([Buffer.from(audioBase64, 'base64')]);
                    formData.append('file', blob, fileName ?? 'audio.bin');
                }

                if (language) {
                    formData.append('language', language);
                }
                if (prompt) {
                    formData.append('prompt', prompt);
                }
                if (temperature !== undefined) {
                    formData.append('temperature', String(temperature));
                }

                return await requestMultipartText(config, '/v1/audio/transcriptions', formData, {
                    response_format: responseFormat,
                });
            });

            return {
                content: [{ type: 'text', text: payload.text }],
            };
        },
    );
}
