import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Port 9Router listens on by default (`npx 9router`). */
export const DEFAULT_DISCOVERY_PORTS = [20128];

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 1500;

/** Header the 9Router CLI uses to authenticate against a local instance. */
const CLI_TOKEN_HEADER = 'x-9r-cli-token';

const CLI_TOKEN_SALT = '9r-cli-auth';

export type DiscoveryOptions = {
    /** Ports to probe. */
    ports?: number[];
    /** Per-request timeout in milliseconds. */
    timeoutMs?: number;
};

export type DiscoveredInstance = {
    baseUrl: string;
};

/** Where the local 9Router instance keeps its data, same layout the CLI uses. */
function localDataDir(): string {
    const custom = process.env.DATA_DIR?.trim();
    if (custom) {
        return custom;
    }

    return process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '9router')
        : path.join(os.homedir(), '.9router');
}

async function readTrimmed(filePath: string): Promise<string | undefined> {
    try {
        const content = (await readFile(filePath, 'utf8')).trim();
        return content || undefined;
    } catch {
        return undefined;
    }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * True when the URL names a loopback host. The CLI token is an admin
 * credential for this machine's 9Router, so it only ever goes to loopback:
 * a LAN address may be a forwarded port and a remote URL is someone else's.
 */
export function isLoopbackBaseUrl(baseUrl: string): boolean {
    try {
        return LOOPBACK_HOSTS.has(new URL(baseUrl).hostname);
    } catch {
        return false;
    }
}

/**
 * Resolve an API path under `baseUrl`, keeping any path prefix it carries
 * (`http://host/9router/` + `api/keys`), the way the tool client does.
 */
function endpointUrl(baseUrl: string, pathname: string): URL {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return new URL(pathname.replace(/^\//, ''), base);
}

/** `9router` answers `{"ok":true}` on `/api/health`. */
async function isHealthy(baseUrl: string, timeoutMs: number): Promise<boolean> {
    try {
        const response = await fetch(endpointUrl(baseUrl, 'api/health'), {
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
            return false;
        }

        const payload = (await response.json()) as { ok?: unknown };
        return payload?.ok === true;
    } catch {
        return false;
    }
}

/**
 * Fallback probe for instances that gate `/api/health` behind auth: the
 * dashboard page is served unauthenticated and names the product.
 */
async function servesNineRouterDashboard(baseUrl: string, timeoutMs: number): Promise<boolean> {
    try {
        const response = await fetch(endpointUrl(baseUrl, ''), {
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
            return false;
        }

        const html = await response.text();
        // The dashboard sets `<title>9Router - ...</title>`.
        return /<title>[^<]*9router/i.test(html);
    } catch {
        return false;
    }
}

async function isNineRouter(baseUrl: string, timeoutMs: number): Promise<boolean> {
    if (await isHealthy(baseUrl, timeoutMs)) {
        return true;
    }

    return servesNineRouterDashboard(baseUrl, timeoutMs);
}

type ApiKeyEntry = {
    key?: unknown;
    isActive?: unknown;
    access?: { restricted?: unknown };
};

/**
 * Pick the key the tools should use: an active one, preferring a key without a
 * per-model allow list, since every tool shares it.
 */
function pickApiKey(entries: ApiKeyEntry[] | undefined): string | undefined {
    const usable = (entries ?? []).filter(
        (entry): entry is ApiKeyEntry & { key: string } =>
            typeof entry.key === 'string' && entry.key !== '' && entry.isActive !== false,
    );
    const unrestricted = usable.find((entry) => entry.access?.restricted !== true);
    return (unrestricted ?? usable[0])?.key;
}

export type LookupApiKeyOptions = {
    /** Per-request timeout in milliseconds. */
    timeoutMs?: number;
    /** The caller already confirmed `baseUrl` serves 9Router, so skip the probe. */
    verified?: boolean;
};

/**
 * Read an API key the local instance already has, using the same
 * machine-scoped token the 9Router CLI builds. The secret stays on disk and
 * only its hash travels, and only to a loopback URL that answers as 9Router.
 */
export async function lookupLocalApiKey(
    baseUrl: string,
    options: LookupApiKeyOptions = {},
): Promise<string | undefined> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
    if (!isLoopbackBaseUrl(baseUrl)) {
        return undefined;
    }

    const dataDir = localDataDir();
    const machineId = await readTrimmed(path.join(dataDir, 'machine-id'));
    const cliSecret = await readTrimmed(path.join(dataDir, 'auth', 'cli-secret'));
    if (!machineId || !cliSecret) {
        return undefined;
    }

    // Another app may hold the port; it must not receive the token.
    if (!options.verified && !(await isNineRouter(baseUrl, timeoutMs))) {
        return undefined;
    }

    const token = createHash('sha256')
        .update(`${machineId}${CLI_TOKEN_SALT}${cliSecret}`)
        .digest('hex')
        .slice(0, 16);

    try {
        const response = await fetch(endpointUrl(baseUrl, 'api/keys'), {
            headers: { [CLI_TOKEN_HEADER]: token },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
            return undefined;
        }

        const payload = (await response.json()) as { keys?: ApiKeyEntry[] };
        return pickApiKey(payload?.keys);
    } catch {
        return undefined;
    }
}

/**
 * Find a running 9Router on this machine. Returns the first instance that
 * answers its health check, or `null` when none is running.
 */
export async function discoverLocalInstance(
    options: DiscoveryOptions = {},
): Promise<DiscoveredInstance | null> {
    const ports = options.ports?.length ? options.ports : DEFAULT_DISCOVERY_PORTS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;

    for (const port of ports) {
        for (const host of ['127.0.0.1', 'localhost']) {
            const baseUrl = `http://${host}:${port}`;
            if (await isNineRouter(baseUrl, timeoutMs)) {
                return { baseUrl };
            }
        }
    }

    return null;
}
