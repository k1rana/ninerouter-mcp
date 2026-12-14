#!/usr/bin/env node
import { discoverLocalInstance } from './lib/discovery.js';
import { getConfig, getDiscoverySettings, resolveConfigPath } from './ninerouter-client.js';

/**
 * `ninerouter-mcp discover` — report which 9Router instance the server would
 * use, without starting the MCP transport.
 */
async function main(): Promise<void> {
    const configPath = resolveConfigPath(process.argv);
    const settings = await getDiscoverySettings({ configPath });
    const ports = `${settings.ports.length > 1 ? 'ports' : 'port'} ${settings.ports.join(', ')}`;

    if (settings.enabled) {
        const discovered = await discoverLocalInstance({
            ports: settings.ports,
            timeoutMs: settings.timeoutMs,
        });
        console.log(
            discovered
                ? `Local instance: ${discovered.baseUrl}`
                : `Local instance: none running on ${ports}`,
        );
    } else {
        console.log('Local instance: not probed, discovery is disabled');
    }

    try {
        const config = await getConfig({ configPath });
        console.log(`Base URL: ${config.baseUrl} (${config.source})`);
        console.log(
            `API key: ${config.apiKey ? 'available' : 'not set'}${
                config.apiKeySource ? ` (${config.apiKeySource})` : ''
            }`,
        );
        if (config.apiKeySource === 'discovered') {
            console.log('Under --http the key is not looked up unless [discovery] api_key = true.');
        }
    } catch (error) {
        console.log(`Base URL: none (${error instanceof Error ? error.message : String(error)})`);
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
