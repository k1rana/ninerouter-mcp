import { access, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'toml';
import {
    DEFAULT_DISCOVERY_PORTS,
    DEFAULT_DISCOVERY_TIMEOUT_MS,
    discoverLocalInstance,
    isLoopbackBaseUrl,
    lookupLocalApiKey,
} from './lib/discovery.js';

export type NinerouterConfig = {
    baseUrl: string;
    apiKey?: string;
    /** Where `baseUrl` came from: the config sources, or a local instance. */
    source: 'configured' | 'discovered';
    /** Where `apiKey` came from, absent when no key was found. */
    apiKeySource?: 'configured' | 'discovered';
    defaultModels?: {
        webSearch?: string[];
        webFetch?: string[];
        generateImage?: string[];
        textToSpeech?: string[];
        speechToText?: string[];
        embeddings?: string[];
    };
    listModels?: {
        limit?: number;
        offset?: number;
        cacheTtlMs?: number;
    };
};

export type NinerouterConfigFile = {
    base_url?: string;
    api_key?: string;
    ninerouter?: {
        base_url?: string;
        api_key?: string;
    };
    default_models?: {
        web_search?: string | string[];
        web_fetch?: string | string[];
        generate_image?: string | string[];
        text_to_speech?: string | string[];
        speech_to_text?: string | string[];
        embeddings?: string | string[];
    };
    list_models?: {
        limit?: number;
        offset?: number;
        cache_ttl_seconds?: number;
    };
    discovery?: {
        enabled?: boolean;
        ports?: number[];
        timeout_ms?: number;
        /** Look up an API key from the local instance when none is configured. */
        api_key?: boolean;
    };
};

export type NinerouterConfigOptions = {
    configPath?: string;
    /**
     * Whether to look up a local API key when `[discovery] api_key` is unset.
     * Defaults to true. The HTTP server passes false: its endpoint is open to
     * whoever reaches it, so it only carries a key the user chose to give it.
     */
    discoverApiKeyByDefault?: boolean;
};

export type DiscoverySettings = {
    enabled: boolean;
    ports: number[];
    timeoutMs: number;
    /** Look up a local API key when none is configured. */
    apiKey: boolean;
};

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), '.config', 'ninerouter-mcp', 'config.toml');

// Built-in defaults for `list_models`; config.toml `[list_models]` overrides these.
export const LIST_MODELS_DEFAULTS = {
    limit: 20,
    offset: 0,
    cacheTtlMs: 60_000,
} as const;

export function getDefaultConfigPath(): string {
    return DEFAULT_CONFIG_PATH;
}

export function resolveConfigPath(argv: string[]): string | undefined {
    for (let index = 2; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--config' || argument === '--config-file' || argument === '-c') {
            const nextValue = argv[index + 1];
            if (!nextValue) {
                throw new Error(`Missing value for ${argument}.`);
            }
            return nextValue;
        }

        if (argument.startsWith('--config=') || argument.startsWith('--config-file=')) {
            return argument.slice(argument.indexOf('=') + 1);
        }
    }

    return process.env.NINEROUTER_CONFIG?.trim() || undefined;
}

function normalizeBaseUrl(baseUrl: string): string {
    return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

function pickConfigValue(
    configFile: NinerouterConfigFile,
    key: 'base_url' | 'api_key',
): string | undefined {
    const nestedValue = configFile.ninerouter?.[key];
    if (typeof nestedValue === 'string' && nestedValue.trim()) {
        return nestedValue.trim();
    }

    const topLevelValue = configFile[key];
    if (typeof topLevelValue === 'string' && topLevelValue.trim()) {
        return topLevelValue.trim();
    }

    return undefined;
}

async function loadConfigFile(configPath: string): Promise<NinerouterConfigFile | null> {
    try {
        await access(configPath);
    } catch {
        return null;
    }

    const raw = await readFile(configPath, 'utf8');
    const parsed = parseToml(raw);
    return parsed as NinerouterConfigFile;
}

function resolveDiscoverySettings(
    configFile: NinerouterConfigFile | null,
    options: NinerouterConfigOptions,
): DiscoverySettings {
    const discoveryFile = configFile?.discovery;
    return {
        enabled: discoveryFile?.enabled !== false,
        ports: discoveryFile?.ports?.length ? discoveryFile.ports : DEFAULT_DISCOVERY_PORTS,
        timeoutMs:
            typeof discoveryFile?.timeout_ms === 'number'
                ? discoveryFile.timeout_ms
                : DEFAULT_DISCOVERY_TIMEOUT_MS,
        apiKey:
            typeof discoveryFile?.api_key === 'boolean'
                ? discoveryFile.api_key
                : (options.discoverApiKeyByDefault ?? true),
    };
}

/** The `[discovery]` settings `getConfig` would use, for reporting. */
export async function getDiscoverySettings(
    options: NinerouterConfigOptions = {},
): Promise<DiscoverySettings> {
    const configFile = await loadConfigFile(options.configPath ?? DEFAULT_CONFIG_PATH);
    return resolveDiscoverySettings(configFile, options);
}

/** An environment variable's value, with blank treated as unset. */
function envValue(name: string): string | undefined {
    return process.env[name]?.trim() || undefined;
}

export async function getConfig(options: NinerouterConfigOptions = {}): Promise<NinerouterConfig> {
    const configPath = options.configPath ?? DEFAULT_CONFIG_PATH;
    const configFile = await loadConfigFile(configPath);
    const baseUrlFromFile = configFile ? pickConfigValue(configFile, 'base_url') : undefined;
    const apiKeyFromFile = configFile ? pickConfigValue(configFile, 'api_key') : undefined;

    const configuredBaseUrl = baseUrlFromFile ?? envValue('NINEROUTER_URL');
    const configuredApiKey = apiKeyFromFile ?? envValue('NINEROUTER_KEY');

    const {
        enabled: discoveryEnabled,
        ports: discoveryPorts,
        timeoutMs: discoveryTimeoutMs,
        apiKey: discoveryApiKey,
    } = resolveDiscoverySettings(configFile, options);

    // `auto` asks for a discovered URL even when the environment names one.
    const wantsAuto = configuredBaseUrl?.toLowerCase() === 'auto';
    if (wantsAuto && !discoveryEnabled) {
        throw new Error(
            `base_url is "auto" but discovery is disabled in ${configPath}. ` +
                `Enable it with [discovery] enabled = true, or set an explicit base_url.`,
        );
    }

    const needsUrl = wantsAuto || !configuredBaseUrl;
    if (needsUrl && !discoveryEnabled) {
        throw new Error(
            `NINEROUTER_URL is required. Set it in ${configPath} or as an environment variable.`,
        );
    }

    const discovered = needsUrl
        ? await discoverLocalInstance({
              ports: discoveryPorts,
              timeoutMs: discoveryTimeoutMs,
          })
        : null;

    // `auto` never falls back to the literal string as a URL.
    if (needsUrl && !discovered) {
        throw new Error(
            `No local 9Router instance found on ports ${discoveryPorts.join(', ')}. ` +
                `Set base_url in ${configPath} or NINEROUTER_URL to point at a 9Router instance.`,
        );
    }

    const baseUrl = discovered?.baseUrl ?? (configuredBaseUrl as string);
    const source: NinerouterConfig['source'] = discovered ? 'discovered' : 'configured';

    // A local instance may require a key the config never named. The token
    // that reads it is machine-scoped, so it only goes to a loopback URL, and
    // only when no key was configured.
    const discoveredKey =
        !configuredApiKey && discoveryEnabled && discoveryApiKey && isLoopbackBaseUrl(baseUrl)
            ? await lookupLocalApiKey(baseUrl, {
                  timeoutMs: discoveryTimeoutMs,
                  verified: Boolean(discovered),
              })
            : undefined;
    const apiKey = configuredApiKey ?? discoveredKey;
    const apiKeySource: NinerouterConfig['apiKeySource'] = configuredApiKey
        ? 'configured'
        : discoveredKey
          ? 'discovered'
          : undefined;

    // Convert snake_case to camelCase and normalize string to array
    const normalizeToArray = (value: string | string[] | undefined): string[] | undefined => {
        if (!value) return undefined;
        return Array.isArray(value) ? value : [value];
    };

    const defaultModels = configFile?.default_models
        ? {
              webSearch: normalizeToArray(configFile.default_models.web_search),
              webFetch: normalizeToArray(configFile.default_models.web_fetch),
              generateImage: normalizeToArray(configFile.default_models.generate_image),
              textToSpeech: normalizeToArray(configFile.default_models.text_to_speech),
              speechToText: normalizeToArray(configFile.default_models.speech_to_text),
              embeddings: normalizeToArray(configFile.default_models.embeddings),
          }
        : undefined;

    const listModelsFile = configFile?.list_models;
    const listModels = listModelsFile
        ? {
              limit: listModelsFile.limit,
              offset: listModelsFile.offset,
              cacheTtlMs:
                  typeof listModelsFile.cache_ttl_seconds === 'number'
                      ? Math.round(listModelsFile.cache_ttl_seconds * 1000)
                      : undefined,
          }
        : undefined;

    return {
        baseUrl: normalizeBaseUrl(baseUrl),
        apiKey: apiKey ? apiKey : undefined,
        source,
        apiKeySource,
        defaultModels,
        listModels,
    };
}

function buildUrl(
    baseUrl: string,
    pathname: string,
    query?: Record<string, string | number | boolean | undefined>,
): URL {
    const url = new URL(pathname.replace(/^\//, ''), baseUrl);

    for (const [key, value] of Object.entries(query ?? {})) {
        if (value === undefined) {
            continue;
        }
        url.searchParams.set(key, String(value));
    }

    return url;
}

function authHeaders(apiKey?: string): Record<string, string> {
    return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

async function readErrorMessage(response: Response): Promise<string> {
    const text = await response.text();
    if (!text) {
        return `${response.status} ${response.statusText}`;
    }

    try {
        const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
        if (typeof parsed.message === 'string') {
            return parsed.message;
        }
        if (typeof parsed.error === 'string') {
            return parsed.error;
        }
        if (parsed.error && typeof parsed.error === 'object' && 'message' in parsed.error) {
            const message = (parsed.error as { message?: unknown }).message;
            if (typeof message === 'string') {
                return message;
            }
        }
    } catch {
        // Fall through to the raw text body.
    }

    return text;
}

function ensureOk(response: Response, action: string): Promise<Response> | Response {
    if (response.ok) {
        return response;
    }

    return readErrorMessage(response).then((message) => {
        throw new Error(`9Router ${action} failed with ${response.status}: ${message}`);
    });
}

export async function requestJson<TResponse>(
    config: NinerouterConfig,
    pathname: string,
    body: unknown,
    query?: Record<string, string | number | boolean | undefined>,
): Promise<TResponse> {
    const response = await fetch(buildUrl(config.baseUrl, pathname, query), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...authHeaders(config.apiKey),
        },
        body: JSON.stringify(body),
    });

    await ensureOk(response, pathname);
    return (await response.json()) as TResponse;
}

export async function requestGetJson<TResponse>(
    config: NinerouterConfig,
    pathname: string,
    query?: Record<string, string | number | boolean | undefined>,
): Promise<TResponse> {
    const response = await fetch(buildUrl(config.baseUrl, pathname, query), {
        method: 'GET',
        headers: {
            ...authHeaders(config.apiKey),
        },
    });

    await ensureOk(response, pathname);
    return (await response.json()) as TResponse;
}

export async function requestBinary(
    config: NinerouterConfig,
    pathname: string,
    body: unknown,
    query?: Record<string, string | number | boolean | undefined>,
): Promise<{ base64: string; contentType: string | null }> {
    const response = await fetch(buildUrl(config.baseUrl, pathname, query), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...authHeaders(config.apiKey),
        },
        body: JSON.stringify(body),
    });

    await ensureOk(response, pathname);
    const buffer = Buffer.from(await response.arrayBuffer());
    return {
        base64: buffer.toString('base64'),
        contentType: response.headers.get('content-type'),
    };
}

export async function requestMultipartText(
    config: NinerouterConfig,
    pathname: string,
    formData: FormData,
    query?: Record<string, string | number | boolean | undefined>,
): Promise<{ text: string; contentType: string | null }> {
    const response = await fetch(buildUrl(config.baseUrl, pathname, query), {
        method: 'POST',
        headers: {
            ...authHeaders(config.apiKey),
        },
        body: formData,
    });

    await ensureOk(response, pathname);
    return {
        text: await response.text(),
        contentType: response.headers.get('content-type'),
    };
}

export async function createFileBlob(filePath: string): Promise<Blob> {
    const content = await readFile(filePath);
    return new Blob([content]);
}

export function fileNameFromPath(filePath: string): string {
    return path.basename(filePath);
}
