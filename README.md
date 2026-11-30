# dsh-exa-web-search

Adds **Exa** as a provider for the DeepSeek Harness web capability, so the built-in
**Web search and fetch** settings page can select it for both web search and web
fetch.

## What it adds

- **Exa** in *Web search provider*. Every `web_search` call then runs through Exa.
- **Exa** in *Fetch provider*. Every `web_fetch` call then runs through Exa's page
  extraction.
- **Exa** settings card on the plugin's own page (**Plugins → Exa web search**),
  where the API key is entered. The row's configure control opens the same card.

The provider registers into the `ctx.web` registry that DeepSeek Harness already
uses for its own providers. The dropdown is built from that registry at runtime,
so Exa appears next to the shipped choices and is selected like any of them.

## Install

### From GitHub

The bundle installs straight from this repository. The profile pins the resolved
commit, so an update is an explicit reinstall rather than a silent change.

```
plugin_manager → install_bundle
target: github:Skirja/dsh-exa-web-search
```

### From a local checkout

For development, install the package directory instead of the repository:

```
plugin_manager → install_bundle
target: /absolute/path/to/dsh-exa-web-search
```

A directory install is a **link**: edits take effect after a re-enable with no
commit needed, and the plugin's *Code source* then points at that directory.
Use the GitHub install for anything you intend to keep.

### After installing

1. **Settings → Plugins → Web search and fetch** — set *Web search provider* and
   *Fetch provider* to **Exa**.
2. **Plugins → Exa web search** — paste an Exa API key if you have one.

The row appears as `exa-web-search`. The tool names, schemas, and output format
stay exactly as they were; only the provider behind them changes.

### Updating

```
plugin_manager → remove_bundle,   target: dsh-exa-web-search
plugin_manager → install_bundle,  target: github:Skirja/dsh-exa-web-search
```

The API key survives an update: it lives in the credential store under
`EXA_API_KEY`, not inside the package.

### Uninstalling

Remove the bundle. To remove the credential too, clear it from the Exa card
first — the key outlives the package.

## Requirements

- DeepSeek Harness **0.2.2-rc.5** (Desktop or Web) with the `ctx.web` capability
  seam. Every behavior described here was verified against that release on
  Windows; the Host half uses only `fetch`, so nothing is platform-specific.
- An Exa API key is optional: without one the provider runs on Exa's keyless rate
  limit.

## Choosing it

Open **Settings → Plugins → Web search and fetch**:

1. Set *Web search provider* to **Exa** to route searches through Exa.
2. Set *Fetch provider* to **Exa** to route page fetches through Exa.
3. Leave either on *Automatic* to let the seam decide; see the `Automatic`
   limitation below for the one case where that can resolve to Exa.

Selecting Exa for one capability does not change the other.

## The two transports

| Transport | When it runs | Needs |
| --- | --- | --- |
| REST | an Exa API key resolves | `api.exa.ai`, `x-api-key` |
| Keyless | no key resolves | `mcp.exa.ai/mcp` with an explicit tool list, free rate limit |

With no key configured, Exa still answers search and fetch through its hosted MCP
endpoint at a free rate limit. That path asks the endpoint for
`web_search_advanced_exa` and `web_fetch_exa`: the advanced tool returns the same
JSON shape as the REST API, so one mapper serves both transports and keyless
search can still ask for a generated summary. If a configured endpoint omits the
advanced tool, the provider falls back to `web_search_exa` and its text layout.
A single HTTP 429 on the REST path is retried once before it is reported.

The key is read in this order: the credential store, then the `EXA_API_KEY`
environment variable. The **Exa** card on the plugin's page writes the first one.
*Remove key* clears the credential store only; if `EXA_API_KEY` is also set in the
environment, Exa keeps using that key, and the card says so.

## Configuration

The plugin row accepts these fields, all optional. They live in the loader row
config (`cordis.patch.yml`), not in the settings card. The bundle declares no
loader schema, so an unusable value is rejected by the plugin at activation with
a message naming the field rather than before the row loads.

| Field | Default | Meaning |
| --- | --- | --- |
| `transport` | `auto` | `auto`, `rest`, or `mcp`. `rest` refuses to run without a key; `mcp` always uses the keyless endpoint. |
| `searchType` | `auto` | Exa search mode for the REST path: `auto`, `lite`, `deep-lite`, `deep`, `fast`, `instant`, `deep-reasoning`. |
| `maxResults` | `10` | Source cap when the tool does not request one. Clamped to 1–100. |
| `category` | empty | Force one Exa category: `company`, `publication`, `news`, `pdf`, `github`, `personal site`, `people`, `financial report`. `publication` and `pdf` target papers and documents. |
| `maxBodyChars` | `60000` | Character budget for one fetched page. |
| `timeoutMs` | `30000` | Per-request budget. |
| `apiBaseURL` | `https://api.exa.ai` | REST origin. |
| `mcpEndpoint` | `https://mcp.exa.ai/mcp?tools=…` | Keyless endpoint, including the explicit tool list. |
| `summaries` | `true` | Ask Exa for a query-focused prose summary of each result instead of showing the page's raw highlights. Costs about $1 per 1,000 pages. |
| `excludeSections` | `header`, `navigation`, `banner`, `sidebar`, `footer`, `metadata` | Ask Exa to drop these page sections. Best-effort: on pages where its classifier does nothing (the Laravel docs are one), the text is unchanged. |
| `textVerbosity` | `standard` | REST fetch text rendering: `compact`, `standard`, or `full`. |
| `trimFooter` | `true` | Remove an obvious trailing site footer from fetched text. Fires only when a copyright line sits in the last half of the document, at least six short lines follow it, at least 80% of those lines are short, and the cut stays under 40% of the page. Pages that fail a test are returned whole. |

`excludeSections` and `textVerbosity` shape the **REST** fetch only, and Exa's
section classifier is best-effort — measured on the Laravel docs, all three
`verbosity` values and the section filter returned byte-identical text.
`trimFooter` is the reliable cleanup and applies to both transports.

## Limitations

- **Keyless needs a direct IPv4 connection.** Exa answers `403` for keyless
  requests that arrive over IPv6 or through a proxy. Configure an API key on such
  a network; the error message says so.
- **Keyless is rate limited.** Exhausting the free limit produces a rate-limit
  failure, not a fallback to another provider.
- **Neither transport reports the target page's HTTP status.** The keyless tool
  returns extracted text only, and a successful REST `/contents` result carries
  no upstream status either, so a page that answers 404 but still yields text is
  reported as `200`. A crawl that fails outright reports its own
  `error.httpStatusCode`.
- **Keyless search has two parsers.** The primary path calls
  `web_search_advanced_exa`, which returns the REST JSON shape. Only when a
  configured endpoint omits that tool does the provider fall back to
  `web_search_exa` and recover titles, URLs, dates, and highlight text from the
  `Title:` / `URL:` / `Published:` / `Author:` block layout. A layout change on
  Exa's side surfaces as missing fields, not a crash.
- **`Automatic` may resolve to Exa.** When no provider is configured and the
  route's own provider cannot authenticate, the seam falls through: it selects
  Exa when Exa is the only usable provider, and fails with
  `WEB_PROVIDER_AMBIGUOUS` when another usable provider is registered too. Exa
  reports itself available because the keyless path can run — not because it
  always succeeds, which still depends on the network and the free rate limit.
  Select an explicit provider if a silent third-party fallback is unacceptable.
- **Queries and URLs leave this machine** for Exa's servers, like any web search
  provider. The API key itself is sent only to Exa.
- **The key survives uninstalling this plugin.** It lives in the credential store
  as `EXA_API_KEY`; remove it from the Exa card (Plugins → Exa web search) before
  uninstalling, or clear that reference with the credential tooling of your
  deployment.

## Files

| File | Role |
| --- | --- |
| `index.js` | Host plugin: row-config validation, provider registration, key resolution. |
| `provider.js` | REST and keyless-MCP transports plus the seam mapping. |
| `client.js` | Client plugin: the settings card. |
| `cordis.patch.yml` | Inserts the plugin row. |
| `locale/*.json` | Display metadata for the plugin inventory. |
| `CHANGELOG.md` | Version history. |
| `LICENSE` | MIT. |

## Notes

- Nothing here is OS-specific: the Host half uses `fetch` only, and the client
  half runs in the browser.
- The API key is stored in the credential store as `EXA_API_KEY`, never in
  configuration.
- The settings card is English-only. The bundle registers no additional UI
  language, so installing it never changes the application's language.

## License

MIT. See [LICENSE](LICENSE). The Exa name and service belong to Exa Labs.
