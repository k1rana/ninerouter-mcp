9Router MCP Server
==================

[![CI](https://github.com/k1rana/ninerouter-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/k1rana/ninerouter-mcp/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/ninerouter-mcp.svg)](https://www.npmjs.com/package/ninerouter-mcp)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](https://www.npmjs.com/package/ninerouter-mcp)

MCP server that exposes 9Router capabilities as native tools for any MCP client: model discovery, automatic fallback, and Zod-validated inputs.

> **Status:** 9Router already hides provider-specific complexity behind a single API. This server exposes that API through MCP, so agents and apps can call web search, web fetch, image generation, TTS, STT, and embeddings as standard MCP tools: no skill-file loading, no per-provider glue code.

## Why use it

- Tools are always registered; no manual skill loading (saves tokens and context).
- Automatic model fallback when the primary model fails.
- Zod-validated inputs with clear error messages before any network call.
- One config file for endpoint, auth, and default models with fallback chains.
- Single transport (`stdio`); works with any MCP-capable client.

Chat / code generation is intentionally **not** included. That is what the host model is for.

## Contents

- [Installation](#installation)
- [Configuration](#configuration)
- [Run](#run)
- [Tools](#tools)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [License](#license)

## Installation

The package is `ninerouter-mcp` on npm. The JSON body is identical across every MCP client. Only the top-level key and file path differ. Paste the block into the right key in your client's config:

```json
{
    "ninerouter": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "ninerouter-mcp"],
        "env": {
            "NINEROUTER_URL": "http://localhost:20128"
        }
    }
}
```

Top-level keys by client: VS Code (`servers`), OpenCode (`mcp`, rename `env` → `environment`, set `type: "local"` and `enabled: true`), Claude Code / Cursor / Windsurf / Claude Desktop / Zed (`mcpServers` or `context_servers`, drop the `type` line). JetBrains uses a UI dialog at **Settings → Tools → AI Assistant → MCP** with the same command, args, and env.

### Claude Code

```bash
claude mcp add --scope user ninerouter -e NINEROUTER_URL=http://localhost:20128 -- npx -y ninerouter-mcp
```

### Codex CLI

```bash
codex mcp add ninerouter --env NINEROUTER_URL=http://localhost:20128 -- npx -y ninerouter-mcp
```

### Hermes Agent

Add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
    ninerouter:
        command: npx
        args:
            - -y
            - ninerouter-mcp
        env:
            NINEROUTER_URL: http://localhost:20128
```

## Configuration

The server needs a 9Router base URL, plus an API key if the instance requires one. Each can come from the config file, the environment, or a 9Router running on this machine (see [Local discovery](#local-discovery)). Default-model fallbacks for each tool are optional.

Sources, in priority order (highest first):

1. CLI flag `--config <path>` (or `--config-file`, `-c`, `NINEROUTER_CONFIG` env)
2. `~/.config/ninerouter-mcp/config.toml`
3. Environment variables: `NINEROUTER_URL`, `NINEROUTER_KEY`
4. Local discovery, for the base URL or key that none of the above sets

If the config file exists, it wins over environment variables.

### Quick setup

Generate a starter config file and edit it:

```bash
npx ninerouter-mcp create-config
```

This writes `~/.config/ninerouter-mcp/config.toml` and refuses to overwrite an existing file.

### Manual setup (env vars)

**Windows (PowerShell):**

```powershell
$env:NINEROUTER_URL = "http://localhost:20128"
$env:NINEROUTER_KEY = "sk-..."   # optional
```

**macOS / Linux:**

```bash
export NINEROUTER_URL=http://localhost:20128
export NINEROUTER_KEY=sk-...     # optional
```

`NINEROUTER_KEY` is optional and only required when your 9Router instance has auth enabled.

### Manual setup (config file)

```toml
# 9Router base URL (required unless you use local discovery)
base_url = "http://localhost:20128"

# Optional API key
# api_key = "sk-..."

# Default models with fallback support.
# Single string = one model.
# Array = tried in order, first success wins, errors are aggregated.
[default_models]
web_search      = ["tavily", "serper"]
web_fetch       = ["tavily", "jina-reader"]
generate_image  = "openai/dall-e-3"
text_to_speech  = "openai/tts-1"
speech_to_text  = ["openai/whisper-1", "groq/whisper-large-v3-turbo"]
embeddings      = "openai/text-embedding-3-small"

# Defaults for the list_models tool (all optional; these are the built-in values)
[list_models]
limit = 20             # default page size
offset = 0             # default start index
cache_ttl_seconds = 60 # 0 disables caching
```

The `ninerouter` table is also accepted as an alias for top-level `base_url` and `api_key`:

```toml
[ninerouter]
base_url = "http://localhost:20128"
api_key  = "sk-..."
```

Point to a non-default config file:

```bash
npx -y ninerouter-mcp --config /path/to/config.toml
# or
NINEROUTER_CONFIG=/path/to/config.toml npx -y ninerouter-mcp
```

### Local discovery

The server looks up the base URL and the API key separately. When neither the config file nor the environment sets one, it asks a 9Router running on this machine.

| Setting  | Config file | Environment      | Local discovery                                                                          |
| -------- | ----------- | ---------------- | ---------------------------------------------------------------------------------------- |
| Base URL | `base_url`  | `NINEROUTER_URL` | used when both are unset, or when `base_url = "auto"`                                    |
| API key  | `api_key`   | `NINEROUTER_KEY` | used when both are unset and the base URL is loopback; off under `--http` unless enabled |

A config file with only `base_url = "http://localhost:20128"` still gets a key when that 9Router requires one. A config file with only `api_key` still finds the instance.

```toml
# Neither key nor base_url: both come from the local instance
[discovery]
enabled = true
ports = [20128]   # ports to probe
timeout_ms = 1500 # per-request timeout
api_key = true    # read the local instance's API key (default false under --http)
```

Discovery probes `127.0.0.1` and `localhost` on each port, in order, and takes the first one that answers `{"ok":true}` on `/api/health` or serves the 9Router dashboard.

For the key, the server builds the same machine-scoped token the `9router` CLI uses, from files in the 9Router data directory (`%APPDATA%\9router` on Windows, `~/.9router` elsewhere), and asks the instance for its keys on `/api/keys`. You don't copy a key by hand. If the instance has several keys, the server picks an active key with no per-model allow list, because every tool shares the one key.

The token grants admin access to your 9Router, so the server limits where it goes:

- The server sends it only when no key is configured, and only to a loopback `base_url` (`localhost`, `127.0.0.1`, `::1`) that answers as 9Router. A LAN or remote `base_url` never gets it.
- Under `--http` the server skips the key lookup by default. The MCP endpoint has no auth of its own, so anyone who reaches it could spend that key. Set `[discovery] api_key = true` to turn the lookup on, or set the key yourself.

To see which URL and key the server would use, without starting it:

```bash
npx ninerouter-mcp discover
```

## Run

After `npm install` from this repo:

```bash
npm run build
npm start
```

Or in watch mode during development:

```bash
npm run dev
```

Published package users can run it directly:

```bash
npx -y ninerouter-mcp
```

### Serve over HTTP

Add `--http` to serve the MCP endpoint as Streamable HTTP on `/mcp` instead of stdio. Use it when the client cannot spawn a process, or when the server runs on a different host from the client.

```bash
npx -y ninerouter-mcp --http --port 3000 --host 127.0.0.1
```

| Flag            | Default      | Notes                                                                                                                                    |
| --------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--http`        | off          | Serve Streamable HTTP instead of stdio.                                                                                                  |
| `--port` / `-p` | `3000`       | Listen port.                                                                                                                             |
| `--host`        | `127.0.0.1`  | Listen address. Use `0.0.0.0` to accept clients from other machines.                                                                     |
| `--public-url`  | request host | Origin the server uses to build download URLs, for a deployment behind a proxy. Env: `NINEROUTER_MCP_PUBLIC_URL`.                        |
| `--local`       | off          | Assume clients share this server's filesystem: `auto` returns a content block plus `outputPath`, not a URL. Env: `NINEROUTER_MCP_LOCAL`. |

Over HTTP the client may not share the server's filesystem, so a written path can be useless to it. `generate_image` and `text_to_speech` therefore hand back a signed download URL instead of the base64 bytes. The URL looks like `/files/<session>/<id>?exp=<ms>&sig=<hmac>`, expires after 15 minutes, and needs no MCP session: the HMAC is the authorization, so a browser or `curl` can fetch it.

HTTP does not imply another machine, though. When one server process backs many agents on the same host, the client can read the path just fine and a URL only adds a round trip. Pass `--local` for that case: `auto` then behaves like stdio (content block plus `outputPath`), the server stops exposing a download route, and `--public-url` no longer applies. A per-call `return` still overrides the default, so an agent can ask for `inline` or `path` regardless.

## Tools

Every tool is registered with the MCP server at startup. Unless noted, all tools return a single text content block with pretty-printed JSON.

### `list_models`

Look up model ids exposed by 9Router. This tool is optional: every other tool works without it, because each has a configured default model or fallback chain. Call it only to target a specific model or to discover ids that differ from the defaults. It filters by `search`, then pages through the matches with `offset`/`limit`, so a large catalog cannot flood the context window. Each response reports `total`, `count`, `offset`, and `nextOffset` (omitted on the last page). Entries returned for `kind: "web"` also carry `model`, the id to hand to `web_search` or `web_fetch`. The upstream list is cached for about a minute, because 9Router rebuilds the whole catalog on every request (several seconds), so only the first call is slow.

| Parameter | Type    | Required | Description                                                                                              |
| --------- | ------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `kind`    | string  | no       | One of `chat`, `image`, `tts`, `embedding`, `web`, `stt`, `image-to-text`. Omit for default chat models. |
| `search`  | string  | no       | Case-insensitive substring match against model ids/names.                                                |
| `limit`   | number  | no       | Page size (default `20`, max `500`). Use `0` for the whole list.                                         |
| `offset`  | number  | no       | Index of the first model to return (default `0`). Use `nextOffset` to page.                              |
| `refresh` | boolean | no       | Bypass the cache and refetch from 9Router.                                                               |

Defaults can be overridden in `config.toml`:

```toml
[list_models]
limit = 20             # default page size
offset = 0             # default start index
cache_ttl_seconds = 60 # 0 disables caching
```

Built-in defaults (used when a key is omitted): `limit = 20`, `offset = 0`, `cache_ttl_seconds = 60`.

### `web_search`

Search the web through 9Router.

| Parameter      | Type            | Default | Notes                                                                                                                                                            |
| -------------- | --------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`        | string          | —       | Required.                                                                                                                                                        |
| `model`        | string          | —       | Backend id: provider (`tavily`), catalog id (`tavily/search`), or combo (`search-combo`). The server falls back to `provider`, then `default_models.web_search`. |
| `provider`     | string          | —       | Alias for `model`.                                                                                                                                               |
| `maxResults`   | number          | `5`     | 1–100. 9Router caps it to the provider limit.                                                                                                                    |
| `searchType`   | string          | `web`   | `web`, `news`, or `research_paper` (tinyfish only).                                                                                                              |
| `country`      | string          | —       | Country name (`united states`) or ISO 3166-1 alpha-2 code (`us`). The server rewrites it to the format the provider wants.                                       |
| `language`     | string          | —       | For example `en` or `vi`.                                                                                                                                        |
| `timeRange`    | string          | —       | `day`, `week`, `month`, or `year`. Only google-pse, linkup, youcom and searxng read it.                                                                          |
| `domainFilter` | string \| array | —       | Domains to include (`["snyk.io"]`) or exclude (`["-reddit.com"]`). A comma-separated string also works.                                                          |

Each provider reads only the filters its own request builder knows about, so the same call filters differently depending on the backend:

| Provider        | `country`              | `language` | `timeRange` | `domainFilter` |
| --------------- | ---------------------- | ---------- | ----------- | -------------- |
| `tavily`        | name (`united states`) | no         | no          | yes            |
| `exa`           | no                     | no         | no          | yes            |
| `serper`        | code, lowercase (`us`) | yes        | no          | no             |
| `brave-search`  | code, uppercase (`US`) | yes        | no          | no             |
| `perplexity`    | no                     | no         | no          | no             |
| `google-pse`    | code, lowercase (`us`) | yes        | yes         | no             |
| `linkup`        | no                     | no         | yes         | yes            |
| `searchapi`     | code, lowercase (`us`) | yes        | no          | no             |
| `youcom`        | code, uppercase (`US`) | yes        | yes         | yes            |
| `searxng`       | no                     | yes        | yes         | no             |
| `xquik`         | no                     | yes        | no          | no             |
| `tinyfish`      | code, uppercase (`US`) | yes        | no          | yes            |
| `ollama-search` | no                     | no         | no          | no             |
| `glm`           | no                     | no         | no          | no             |

When the chosen provider does not read a filter, the server drops it and says so in the response's `warnings` array, so you can tell an applied filter from an ignored one. The same array reports a country that was rewritten for the provider, a result count that 9Router capped, and a `searchType` the provider cannot use. `perplexity` and `glm` search through a chat model and forward only the query and the result count, which is why none of their filters apply. `ollama-search` hands the country and language to Ollama, whose API ignores both.

### `web_fetch`

Fetch a URL and return it as markdown, text, or HTML.

| Parameter       | Type   | Default    | Notes                                                                                   |
| --------------- | ------ | ---------- | --------------------------------------------------------------------------------------- |
| `url`           | string | —          | Required. Must be a valid URL.                                                          |
| `model`         | string | —          | Backend id: provider (`tavily`), catalog id (`tavily/fetch`), or combo (`fetch-combo`). |
| `provider`      | string | —          | Alias for `model`.                                                                      |
| `format`        | string | `markdown` | `markdown`, `text`, or `html`.                                                          |
| `maxCharacters` | number | `8000`     | Truncation limit.                                                                       |

### `generate_image`

Text-to-image generation, optionally from reference images. Writes the file, then hands it back per `return`: a base64 content block plus `{ outputPath, bytes, contentType }` under stdio, or a signed download URL under HTTP. Omit `outputPath` to write to the OS temp dir.

Every image that comes back is saved, so `n: 3` gives three files. The second and later files get a `-2`, `-3` suffix, and the result becomes `{ files: [...] }`, one entry per file in the same order as the content blocks. A single image keeps the flat shape above. The file type comes from the image bytes, so a JPEG is saved as `.jpg` even when the provider labels it PNG. When a provider answers with a link instead of base64, the server downloads the image and saves it the same way.

| Parameter        | Type     | Default   | Notes                                                                                                                         |
| ---------------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `prompt`         | string   | —         | Required.                                                                                                                     |
| `model`          | string   | —         | e.g. `openai/dall-e-3`, `gemini/gemini-3-pro-image-preview`.                                                                  |
| `provider`       | string   | —         | Alias for `model`.                                                                                                            |
| `images`         | string[] | —         | Up to 10 reference images: file paths, `file://` URLs, `data:image` URLs or http(s) URLs. See below.                          |
| `n`              | number   | `1`       | 1–10. Each image gets its own file.                                                                                           |
| `size`           | string   | —         | e.g. `1024x1024`, `1536x1024`; gpt-image models also take `auto`. Omit for the provider default.                              |
| `quality`        | string   | —         | `low`, `medium`, `high` or `auto` for gpt-image models; `standard` or `hd` for dall-e-3. Omit for the provider default.       |
| `background`     | string   | —         | `transparent`, `opaque` or `auto` on gpt-image models. Transparent needs png or webp output.                                  |
| `outputFormat`   | string   | —         | `png`, `jpeg` or `webp`, on models that support it. The file follows the format that comes back.                              |
| `style`          | string   | —         | `vivid` or `natural` for dall-e-3; a style preset name for Stability models.                                                  |
| `negativePrompt` | string   | —         | What to leave out, on models that accept a negative prompt.                                                                   |
| `seed`           | integer  | —         | Repeatable results, on models that accept a seed.                                                                             |
| `resolution`     | string   | —         | Resolution tier such as `1k`, `2k` or `4k`, on models that offer tiers.                                                       |
| `imageDetail`    | string   | —         | How closely gpt-image models read the `images`: `low`, `high` or `auto`.                                                      |
| `outputPath`     | string   | OS tmpdir | Where to write the file. Default `os.tmpdir()/ninerouter-<slug>-<ts>.<ext>`, with the extension of the image's actual format. |
| `return`         | string   | `auto`    | `auto` returns a content block under stdio and a URL under HTTP; `inline` forces the block; `path` returns the path alone.    |

Reference images go to 9Router in the JSON body: one as `image`, several as `images`, which is how 9Router's providers read them. The server reads a local file itself and sends it as a data URL, the form most providers that take references can decode. It accepts PNG, JPEG, WebP and GIF, and checks the file's bytes rather than its extension. An http(s) URL goes out unchanged, and some providers cannot fetch one, so a file is the safer choice. Over HTTP, a download URL this server returned earlier is read back from disk, so an agent can hand a generated image straight back in for an edit.

Not every model uses references. Models without support ignore them and return a plain text-to-image result, with no error. Some models read a single reference: given several, they use the first or none at all, so pass one image to those.

### `text_to_speech`

Synthesize audio. Writes the file, then hands it back per `return`: a base64 content block plus `{ outputPath, bytes, contentType }` under stdio, or a signed download URL under HTTP. Omit `outputPath` to write to the OS temp dir.

| Parameter    | Type   | Default   | Notes                                                                                                                      |
| ------------ | ------ | --------- | -------------------------------------------------------------------------------------------------------------------------- |
| `input`      | string | —         | Required.                                                                                                                  |
| `model`      | string | —         | e.g. `openai/tts-1`, `edge-tts/vi-VN-HoaiMyNeural`.                                                                        |
| `provider`   | string | —         | Alias for `model`.                                                                                                         |
| `outputPath` | string | OS tmpdir | Where to write the file. Default `os.tmpdir()/ninerouter-<slug>-<ts>.<ext>`. Ext from content-type.                        |
| `return`     | string | `auto`    | `auto` returns a content block under stdio and a URL under HTTP; `inline` forces the block; `path` returns the path alone. |

### `speech_to_text`

Transcribe audio. Provide exactly one of `audioPath` or `audioBase64`.

| Parameter        | Type   | Default | Notes                                                   |
| ---------------- | ------ | ------- | ------------------------------------------------------- |
| `audioPath`      | string | —       | Local file path.                                        |
| `audioBase64`    | string | —       | Base64 payload.                                         |
| `fileName`       | string | derived | Used for the multipart upload filename.                 |
| `model`          | string | —       | e.g. `openai/whisper-1`, `groq/whisper-large-v3-turbo`. |
| `provider`       | string | —       | Alias for `model`.                                      |
| `language`       | string | —       | ISO-639-1 code, e.g. `en`, `vi`.                        |
| `prompt`         | string | —       |                                                         |
| `responseFormat` | string | `json`  | `json`, `text`, `verbose_json`, `srt`, `vtt`.           |
| `temperature`    | number | —       | 0–1.                                                    |

### `embeddings`

Generate embeddings for a string or a batch of strings.

| Parameter        | Type            | Default | Notes                                                         |
| ---------------- | --------------- | ------- | ------------------------------------------------------------- |
| `input`          | string \| array | —       | Required. Either one string or an array of non-empty strings. |
| `model`          | string          | —       | e.g. `openai/text-embedding-3-small`.                         |
| `provider`       | string          | —       | Alias for `model`.                                            |
| `encodingFormat` | string          | `float` | `float` or `base64`.                                          |
| `dimensions`     | number          | —       | Optional override.                                            |

## Behavior notes

- **Fallback chain.** For every model-using tool: if `model`/`provider` is set, only that model is tried. Otherwise the chain in `default_models.<tool>` is tried in order. If all entries fail, the tool throws an `All models failed. Errors: ...` error that includes every per-model message.
- **`model` and `provider` are both optional.** `provider` is an alias for `model`. When neither is set, the tool uses its configured `default_models.<tool>` chain. Set `model` only to force a single backend, because either one overrides the chain.
- **Web ids come in two spellings.** 9Router's catalog publishes `tavily/search` and `tavily/fetch`, while its search and fetch endpoints want the provider itself (`tavily`). Both spellings work here: the action suffix is stripped before the request.
- **Image and audio go to a file first, then to the caller.** `generate_image` and `text_to_speech` request `b64_json` / `mp3` from upstream and write the bytes to `outputPath` (or the OS temp dir if you omit it). Under stdio the caller gets an MCP `image` / `audio` content block plus `{ outputPath, bytes, contentType }`; under HTTP it gets a signed, 15-minute download URL instead, because a path the server wrote may not exist on the client's machine. Start HTTP with `--local` when the client does share the server's filesystem (one server, many agents on one host), and the server returns the stdio shape. Set `return` on either tool to force a shape. Image files take their extension from the image bytes, audio files from the upstream `content-type`.
- **Config file wins over env vars.** If you need different settings for a single run, prefer `--config` over exporting env vars.
- **Local discovery fills in whichever setting is missing.** The base URL and the API key each take the config file value first, then the environment value, then a 9Router found on this machine. `base_url = "auto"` always uses the discovered URL, even when `NINEROUTER_URL` is set. The key lookup only goes to a loopback instance, and `--http` skips it unless `[discovery] api_key = true`.
- **STT multipart upload.** The tool sends the audio as `multipart/form-data`; `fileName` only matters when the upstream provider inspects the filename.
- **`list_models` is trimmed and cached.** The tool caps its output (default `20`) and keeps the full upstream list in memory for about a minute. This is not server-side pagination: `/v1/models` ignores query params and always returns the whole catalog. The cap protects the context window, and the cache protects latency, since 9Router rebuilds the catalog on every request (observed ~7s, even for `/v1/models/<kind>`, which returns a tiny body). Pass `refresh: true` to force a refetch.
- **Config is read once at startup.** Edit `config.toml` or change `NINEROUTER_URL` / `NINEROUTER_KEY`, then restart the MCP server in your client. Hot-reload is not implemented.

## Troubleshooting

- **`NINEROUTER_URL is required`**: discovery is off (`[discovery] enabled = false`) and no base URL is set. Set the env var or add `base_url` to `~/.config/ninerouter-mcp/config.toml`.
- **`No local 9Router instance found`**: no 9Router answered on the probed ports. Start one (`npx 9router`), add its port to `[discovery] ports`, or set `base_url`.
- **401 on a local instance**: the instance requires a key and none was configured or found. Check `npx ninerouter-mcp discover`, then set `api_key` or `NINEROUTER_KEY`. Under `--http`, the local key is only used with `[discovery] api_key = true`.
- **`No model specified and no default_models.<tool> configured`**: either pass `model` in the call or add a `default_models` entry to your config.
- **`All models failed. Errors: ...`**: every fallback model returned an error; the aggregated message includes each one for diagnosis.
- **Auth errors (401/403)**: your 9Router instance requires a key; set `NINEROUTER_KEY` or `api_key` in the config file.
- **STT fails with "Provide audioPath or audioBase64"**: exactly one of those two must be set.

## Development

```bash
npm install
npm run dev          # tsx watch mode
npm run build        # tsc -> dist/
npm start            # node dist/index.js
npm run check        # typecheck + lint + prettier --check
```

Project layout:

```
src/
  index.ts               # bin entry; dispatches create-config, discover or server
  server.ts              # McpServer setup
  ninerouter-client.ts   # config + HTTP helpers
  create-config.ts       # `ninerouter-mcp create-config` subcommand
  discover.ts            # `ninerouter-mcp discover` subcommand
  lib/
    discovery.ts         # local 9Router discovery + API key lookup
    common.ts            # shared fallback + json helpers
  tools/
    models.ts            # list_models
    web.ts               # web_search, web_fetch
    media.ts             # generate_image, text_to_speech, speech_to_text
    embeddings.ts        # embeddings
config.example.toml      # sample config (mirrors create-config output)
```

## License

Apache-2.0. See [LICENSE](LICENSE).
