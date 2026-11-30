/**
 * Registers Exa as a web search provider and a web fetch provider in `ctx.web`.
 *
 * The seam owns selection: this plugin only contributes two provider objects, so
 * the shipped "Web search and fetch" settings page lists Exa next to its own
 * providers without any client-side change. The API key lives in the credential
 * store, written by this bundle's settings card, never in plugin configuration.
 *
 * @module dsh-exa-web-search
 */

import {
  ExaWebProvider,
  EXA_API_KEY_REF,
  EXA_CATEGORIES,
  EXA_DEFAULT_API_BASE,
  EXA_DEFAULT_MCP_ENDPOINT,
  EXA_MAX_RESULTS,
  EXA_MCP_TOOLS,
  EXA_PROVIDER_ID,
  EXA_SECTIONS,
  EXA_TEXT_VERBOSITY,
} from './provider.js'

export {
  ExaError,
  ExaWebProvider,
  EXA_API_KEY_REF,
  EXA_PROVIDER_ID,
  mapRestContent,
  mapRestSearch,
  parseMcpBody,
  parseResultBlock,
  splitResultBlocks,
} from './provider.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'exa-web-search'

/** The web seam this provider registers into. */
export const inject = ['web']

/** Display name shown in both provider menus. */
export const PROVIDER_TITLE = 'Exa'

/**
 * Dropdown sub-text. A plain string rather than localized text: this bundle
 * registers no additional UI language, so a second translation would be dead.
 */
export const PROVIDER_DESCRIPTION = "Natural-language search and clean page text from Exa. Uses your Exa API key when one is configured, otherwise Exa's keyless rate limit."

/** Largest delay Node accepts before it coerces a timer to 1 ms. */
const MAX_TIMER_MS = 2_147_483_647

/** Exa search modes accepted by the REST path. */
const SEARCH_TYPES = new Set(['auto', 'lite', 'deep-lite', 'deep', 'fast', 'instant', 'deep-reasoning'])

/**
 * Defaults for every row-config field. The plugin declares no schema on purpose:
 * a profile-installed bundle resolves only the modules it can reach from its own
 * directory, and `apply` validates these values itself.
 */
export const CONFIG_DEFAULTS = {
  transport: 'auto',
  searchType: 'auto',
  category: '',
  maxResults: 10,
  maxBodyChars: 60_000,
  timeoutMs: 30_000,
  apiBaseURL: EXA_DEFAULT_API_BASE,
  // An explicit tools list replaces Exa's defaults, so it must name every tool used.
  mcpEndpoint: `${EXA_DEFAULT_MCP_ENDPOINT}?tools=${EXA_MCP_TOOLS}`,
  summaries: true,
  excludeSections: ['header', 'navigation', 'banner', 'sidebar', 'footer', 'metadata'],
  textVerbosity: 'standard',
  trimFooter: true,
}

/**
 * Reject one misconfigured field at load time instead of at the first tool call.
 * @param {string} name - config field name for the message.
 * @param {number} value - the candidate.
 * @param {{ min?: number, max?: number }} [range] - inclusive bounds.
 * @returns {number} the validated value.
 */
function requireInteger(name, value, range = {}) {
  const { min = 1, max = MAX_TIMER_MS } = range
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`exa-web-search: ${name} must be an integer from ${min} to ${max}`)
  }
  return value
}

/**
 * Validate an absolute http(s) URL from config or a default.
 * @param {string} name - config field name for the message.
 * @param {string} value - the candidate.
 * @returns {string} the URL without a trailing slash.
 */
function requireUrl(name, value) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`exa-web-search: ${name} must be an absolute http(s) URL`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`exa-web-search: ${name} must be an absolute http(s) URL`)
  }
  return parsed.href.replace(/\/+$/, '')
}

/**
 * Normalize the loader row config, keeping every default explicit.
 * The bundle declares no loader schema, so this is the only validation the row
 * receives; an unusable value throws here, during activation.
 * @param {object} config - the raw row config, possibly absent.
 * @returns {object} the fully resolved settings.
 */
export function resolveSettings(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const merged = { ...CONFIG_DEFAULTS, ...source }
  if (merged.transport !== 'auto' && merged.transport !== 'rest' && merged.transport !== 'mcp') {
    throw new Error('exa-web-search: transport must be "auto", "rest", or "mcp"')
  }
  if (!SEARCH_TYPES.has(merged.searchType)) {
    throw new Error(`exa-web-search: searchType must be one of ${[...SEARCH_TYPES].join(', ')}`)
  }
  if (merged.category !== '' && !EXA_CATEGORIES.includes(merged.category)) {
    throw new Error(`exa-web-search: category must be empty or one of ${EXA_CATEGORIES.join(', ')}`)
  }
  if (typeof merged.summaries !== 'boolean') {
    throw new Error('exa-web-search: summaries must be true or false')
  }
  if (typeof merged.trimFooter !== 'boolean') {
    throw new Error('exa-web-search: trimFooter must be true or false')
  }
  if (!Array.isArray(merged.excludeSections)
    || merged.excludeSections.some(section => typeof section !== 'string' || !EXA_SECTIONS.includes(section))) {
    throw new Error(`exa-web-search: excludeSections must be an array drawn from ${EXA_SECTIONS.join(', ')}`)
  }
  if (!EXA_TEXT_VERBOSITY.includes(merged.textVerbosity)) {
    throw new Error(`exa-web-search: textVerbosity must be one of ${EXA_TEXT_VERBOSITY.join(', ')}`)
  }
  return {
    transport: merged.transport,
    searchType: merged.searchType,
    category: merged.category,
    maxResults: requireInteger('maxResults', merged.maxResults, { min: 1, max: EXA_MAX_RESULTS }),
    maxBodyChars: requireInteger('maxBodyChars', merged.maxBodyChars),
    timeoutMs: requireInteger('timeoutMs', merged.timeoutMs),
    apiBaseURL: requireUrl('apiBaseURL', merged.apiBaseURL),
    mcpEndpoint: requireUrl('mcpEndpoint', merged.mcpEndpoint),
    summaries: merged.summaries,
    excludeSections: [...merged.excludeSections],
    textVerbosity: merged.textVerbosity,
    trimFooter: merged.trimFooter,
  }
}

/**
 * Resolve the Exa API key for one operation: the credential store first, then
 * the ambient environment, matching the seam's documented resolution order.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {Promise<string | undefined>} the key, or `undefined` when unset.
 */
export async function resolveApiKey(ctx) {
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    try {
      const hit = await credentials.resolve(EXA_API_KEY_REF)
      if (typeof hit?.value === 'string' && hit.value.trim() !== '') return hit.value
    } catch {
      // An unreadable store behaves like no stored key: the environment may still answer.
    }
  }
  const fromEnvironment = typeof process === 'undefined' ? undefined : process.env?.[EXA_API_KEY_REF]
  return typeof fromEnvironment === 'string' && fromEnvironment.trim() !== '' ? fromEnvironment : undefined
}

/**
 * Register the Exa search and fetch providers with `ctx.web`.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {object} config - the row config.
 */
export function apply(ctx, config) {
  const settings = resolveSettings(config)
  const provider = new ExaWebProvider({
    ...settings,
    resolveApiKey: () => resolveApiKey(ctx),
  })

  ctx.web.registerSearchProvider({
    id: EXA_PROVIDER_ID,
    title: PROVIDER_TITLE,
    description: PROVIDER_DESCRIPTION,
    available: () => true,
    ready: () => provider.usable(),
    search: (request, signal) => provider.search(request, signal),
  })

  ctx.web.registerFetchProvider({
    id: EXA_PROVIDER_ID,
    title: PROVIDER_TITLE,
    description: PROVIDER_DESCRIPTION,
    available: () => true,
    ready: () => provider.usable(),
    fetch: (request, signal) => provider.fetch(request, signal),
  })
}
