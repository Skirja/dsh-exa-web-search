# Changelog

All notable changes to this project are documented here. This project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-11-30

Documentation release. No runtime change.

### Added

- Install instructions covering both the GitHub spec and a local directory
  checkout, plus what to do after installing.
- Update and uninstall instructions, including the note that the stored API key
  outlives the package.
- This changelog.

### Changed

- The `Files` table now lists `CHANGELOG.md` and `LICENSE`.

## [0.1.0] - 2026-11-30

Initial release.

### Added

- Exa registered as a `ctx.web` search provider **and** fetch provider, so both
  provider menus of the built-in "Web search and fetch" settings page list it.
  The seam keeps the existing tool names, schemas, and output format.
- REST transport against `api.exa.ai` when an Exa API key resolves, authenticated
  with `x-api-key`.
- Keyless transport over Exa's hosted MCP endpoint when no key resolves, asking
  the endpoint for `web_search_advanced_exa` and `web_fetch_exa` so one mapper
  serves both transports. Falls back to `web_search_exa` and its text layout when
  a configured endpoint omits the advanced tool.
- Settings card on the plugin page that writes the API key to the credential
  store under `EXA_API_KEY`; the key never enters configuration.
- Query-focused generated summaries for search results.
- Forced Exa category, section and verbosity options for fetched text, a
  conservative trailing-footer trim, and one retry on a rate-limited REST call.
- Readable errors for a missing key, an invalid key, an exhausted keyless rate
  limit, and an unreachable endpoint.
