/**
 * Exa transport and mapping for the DSH web capability seam (`ctx.web`).
 *
 * One provider serves both capabilities. When an Exa API key resolves, requests
 * go to the REST API (`api.exa.ai`). When none resolves, they go to Exa's hosted
 * MCP server (`mcp.exa.ai/mcp`), which serves search and fetch at Exa's free
 * rate limit without a key. Both paths produce the seam's own result vocabulary,
 * so nothing above this module knows which one ran.
 *
 * Nothing here touches the filesystem, a shell, or a platform path: the module is
 * portable across operating systems by construction.
 */

/** Provider id registered for both the search and the fetch capability. */
export const EXA_PROVIDER_ID = 'exa'

/** Credential reference the settings card writes and this provider resolves. */
export const EXA_API_KEY_REF = 'EXA_API_KEY'

/** REST API origin; the `/search` and `/contents` paths are appended. */
export const EXA_DEFAULT_API_BASE = 'https://api.exa.ai'

/** Hosted MCP endpoint used for the keyless path. */
export const EXA_DEFAULT_MCP_ENDPOINT = 'https://mcp.exa.ai/mcp'

/**
 * Tools this provider asks the hosted endpoint to expose. An explicit `tools`
 * list replaces Exa's defaults, so `web_fetch_exa` is listed even though it is a
 * default: without it the fetch capability would silently disappear.
 */
export const EXA_MCP_TOOLS = 'web_search_advanced_exa,web_fetch_exa'

/** MCP protocol revision this client speaks; the server accepted it in probing. */
export const EXA_MCP_PROTOCOL_VERSION = '2024-11-05'

/** Exa's documented ceiling for `numResults`. */
export const EXA_MAX_RESULTS = 100

/** Page sections Exa can exclude from extracted text (best-effort classification). */
export const EXA_SECTIONS = ['header', 'navigation', 'banner', 'sidebar', 'footer', 'metadata']

/** Text renderings Exa accepts for `contents.text.verbosity`. */
export const EXA_TEXT_VERBOSITY = ['compact', 'standard', 'full']

/** Result categories Exa accepts, from the advanced-search tool schema. */
export const EXA_CATEGORIES = ['company', 'publication', 'news', 'pdf', 'github', 'personal site', 'people', 'financial report']

/** Marker Exa writes for an absent metadata field. */
const EXA_ABSENT = 'N/A'

/** Separator Exa puts between result blocks in one MCP text payload. */
const EXA_BLOCK_SEPARATOR = /\n+---\n+(?=Title: )/

/**
 * One provider failure with a stable code the caller can branch on.
 * The seam turns any thrown error into a structured tool failure, so a code
 * here is for logs and tests rather than for control flow above this module.
 */
export class ExaError extends Error {
  /**
   * @param {string} code - stable identifier such as `EXA_API_KEY_MISSING`.
   * @param {string} message - human-readable explanation.
   * @param {{ cause?: unknown, status?: number }} [details] - optional cause and HTTP status.
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ExaError'
    this.code = code
    if (details.status !== undefined) this.status = details.status
    if (details.cause !== undefined) this.cause = details.cause
  }
}

/**
 * Combine the caller's cancellation signal with this provider's own deadline.
 * @param {AbortSignal | undefined} signal - the seam's signal, when the caller supplied one.
 * @param {number} timeoutMs - per-request budget in milliseconds.
 * @returns {AbortSignal} a signal that aborts on caller cancellation or deadline.
 */
function deadline(signal, timeoutMs) {
  const timer = AbortSignal.timeout(timeoutMs)
  return signal === undefined ? timer : AbortSignal.any([signal, timer])
}

/**
 * Read a JSON body without letting a transport failure or malformed JSON throw
 * past the caller. Cancellation and timeout rejections propagate unchanged, so
 * the caller can classify them instead of seeing a parse error.
 * @param {Response} response - the HTTP response.
 * @returns {Promise<unknown>} the parsed body, or `undefined` when it is not JSON.
 */
async function readJson(response) {
  let text
  try {
    text = await response.text()
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw error
    throw new ExaError('EXA_BAD_RESPONSE', 'The Exa response body could not be read.', { cause: error })
  }
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Describe a failed REST response for an error message.
 * @param {Response} response - the failed response.
 * @param {unknown} payload - its parsed body, when any.
 * @returns {string} a message naming the status and Exa's own explanation.
 */
function describeRestFailure(response, payload) {
  const detail = payload !== null && typeof payload === 'object'
    ? [payload.error, payload.message, payload.error?.message]
      .find(value => typeof value === 'string' && value.trim() !== '')
    : undefined
  const suffix = typeof detail === 'string' ? `: ${detail}` : ''
  if (response.status === 401 || response.status === 403) {
    return `Exa rejected the API key (HTTP ${response.status})${suffix}`
  }
  if (response.status === 402) {
    return `Exa reports no credit for this key (HTTP 402)${suffix}`
  }
  if (response.status === 429) {
    return `Exa rate limit reached (HTTP 429)${suffix}`
  }
  return `Exa request failed (HTTP ${response.status})${suffix}`
}

/**
 * Split an Exa MCP text payload into its per-result blocks.
 * @param {string} text - the tool result text.
 * @returns {string[]} blocks that keep their `Title:` header.
 */
export function splitResultBlocks(text) {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const byRule = trimmed.split(EXA_BLOCK_SEPARATOR)
  if (byRule.length > 1) return byRule.filter(block => block.trim() !== '')
  // The rule is the only trustworthy boundary: a page's own text can contain a
  // line starting "Title: ", so the fallback also requires the URL line after it.
  return trimmed.split(/\n(?=Title: [^\n]*\nURL: )/).filter(block => block.trim() !== '')
}

/**
 * Parse one `Title:/URL:/Published:/Author:/Highlights:` block.
 * @param {string} block - one block from {@link splitResultBlocks}.
 * @returns {{ title?: string, url?: string, publishedAt?: string, author?: string, body: string }}
 *   the block's metadata and its trailing content.
 */
export function parseResultBlock(block) {
  const lines = block.split('\n')
  const parsed = {}
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line === 'Highlights:') {
      index += 1
      break
    }
    if (line.startsWith('Title: ')) parsed.title = line.slice('Title: '.length)
    else if (line.startsWith('URL: ')) parsed.url = line.slice('URL: '.length)
    else if (line.startsWith('Published: ')) parsed.publishedAt = line.slice('Published: '.length)
    else if (line.startsWith('Author: ')) parsed.author = line.slice('Author: '.length)
    else if (line.trim() !== '') break
    index += 1
  }
  const body = lines.slice(index).join('\n').trim()
  const clean = value => (value === undefined || value.trim() === '' || value.trim() === EXA_ABSENT ? undefined : value.trim())
  return {
    title: clean(parsed.title),
    url: clean(parsed.url),
    publishedAt: clean(parsed.publishedAt),
    author: clean(parsed.author),
    body,
  }
}

/**
 * Collapse page text into one readable line.
 *
 * Exa returns a page's own words, so a highlight arrives carrying markdown
 * furniture — heading marks, horizontal rules, GitHub-style alert markers. In a
 * one-line source description that is noise, and it costs the reading model
 * context for nothing, so it is removed here rather than at every render site.
 *
 * @param {string} text - raw excerpt text, possibly multi-line.
 * @returns {string} the cleaned single-line text, or an empty string.
 */
export function cleanExcerpt(text) {
  return text
    .split('\n')
    .map(line => line
      // Heading marks can survive mid-line, after a list bullet or a category
      // label, so they are removed anywhere rather than only at line start. The
      // space after the marks keeps a literal "#1" intact.
      // Exa prefixes a generated summary with a redundant label, sometimes
      // behind the bullet it uses for its own list formatting.
      .replace(/^\s*(?:[-*]\s+)?summary(?: tailored to your query)?:\s*/iu, '')
      .replace(/\s*#{1,6}\s+/gu, ' ')
      .replace(/^\s*>\s*\[!(?:TIP|NOTE|WARNING|IMPORTANT|CAUTION)\]\s*/iu, '')
      .trim())
    .filter(line => line !== '' && !/^[-*_]{3,}$/u.test(line))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Collapse content into a clean single-line excerpt of bounded length.
 * @param {string} text - source text, possibly multi-line.
 * @param {number} limit - maximum characters to keep.
 * @returns {string | undefined} the excerpt, or `undefined` when nothing is left.
 */
function excerptOf(text, limit) {
  const cleaned = cleanExcerpt(text)
  if (cleaned === '') return undefined
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit - 1).trimEnd()}…`
}

/**
 * Drop the accessibility skip-link many sites put before their content, which
 * Exa's extractor keeps as the page's first line.
 * @param {string} text - extracted page text.
 * @returns {string} the text without a leading skip link.
 */
function stripSkipLink(text) {
  return text.replace(/^skip to (?:main )?content\s*\n+/iu, '')
}

/**
 * Build one seam source from a result's fields.
 * @param {{ url?: string, title?: string, publishedAt?: string, summary?: string, snippet?: string }} fields
 *   the candidate fields; `url` must be a non-empty string.
 * @returns {{ url: string, title?: string, snippet?: string, summary?: string, publishedAt?: string } | undefined}
 *   the source, or `undefined` when the URL is unusable.
 */
function toSource(fields) {
  const url = fields.url
  if (typeof url !== 'string' || url.trim() === '') return undefined
  return {
    url: url.trim(),
    ...fields.title === undefined ? {} : { title: fields.title },
    ...fields.snippet === undefined ? {} : { snippet: fields.snippet },
    ...fields.summary === undefined ? {} : { summary: fields.summary },
    ...fields.publishedAt === undefined ? {} : { publishedAt: fields.publishedAt },
  }
}

/**
 * Map an Exa REST `/search` payload onto the seam's search result.
 * @param {unknown} payload - the parsed response body.
 * @param {number} maxResults - the source cap this call must honour.
 * @returns {{ sources: Array<object>, truncated: boolean }} the mapped result.
 */
export function mapRestSearch(payload, maxResults) {
  const results = Array.isArray(payload?.results) ? payload.results : []
  const usable = []
  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    const highlights = Array.isArray(item.highlights)
      ? item.highlights.filter(highlight => typeof highlight === 'string' && highlight.trim() !== '')
      : []
    // Exa's generated summary is prose focused on the query; highlights are the
    // page's own words. Prefer the prose for the source line and keep one
    // highlight as the compact excerpt, so the model reads sentences rather than
    // a slab of page markup.
    const generated = typeof item.summary === 'string'
      ? item.summary
      : item.summary !== null && typeof item.summary === 'object' && typeof item.summary.text === 'string'
        ? item.summary.text
        : undefined
    const fallbackText = highlights.length > 0
      ? highlights.join('\n\n')
      : typeof item.text === 'string' ? item.text : ''
    const summaryText = generated !== undefined && generated.trim() !== '' ? generated : fallbackText
    const source = toSource({
      url: item.url,
      title: typeof item.title === 'string' && item.title.trim() !== '' ? item.title : undefined,
      snippet: excerptOf(highlights[0] ?? summaryText, 280),
      summary: excerptOf(summaryText, 4000),
      publishedAt: typeof item.publishedDate === 'string' && item.publishedDate.trim() !== '' ? item.publishedDate : undefined,
    })
    if (source !== undefined) usable.push(source)
  }
  return { sources: usable.slice(0, maxResults), truncated: usable.length > maxResults }
}

/**
 * Map an Exa REST `/contents` payload onto the seam's fetch result.
 * @param {unknown} payload - the parsed response body.
 * @param {string} requestedUrl - the URL this call asked for.
 * @param {number} maxBodyChars - the character budget the request declared.
 * @returns {{ url: string, statusCode: number, body: { kind: 'text', content: string }, truncated: boolean }}
 *   the mapped result.
 */
export function mapRestContent(payload, requestedUrl, maxBodyChars) {
  const results = Array.isArray(payload?.results) ? payload.results : []
  const first = results.find(item => item !== null && typeof item === 'object' && typeof item.text === 'string')
  if (first !== undefined) {
    const text = stripSkipLink(first.text)
    const url = typeof first.url === 'string' && first.url.trim() !== '' ? first.url : requestedUrl
    // The request asks for one character beyond the budget, so "over budget"
    // is exact rather than an equality guess on a page that fits precisely.
    const truncated = text.length > maxBodyChars
    return {
      url,
      statusCode: 200,
      body: { kind: 'text', content: truncated ? text.slice(0, maxBodyChars) : text },
      truncated,
    }
  }
  const statuses = Array.isArray(payload?.statuses) ? payload.statuses : []
  const failed = statuses.find(entry => entry !== null && typeof entry === 'object' && entry.status === 'error')
  const tag = typeof failed?.error?.tag === 'string' ? failed.error.tag : undefined
  const httpStatusCode = typeof failed?.error?.httpStatusCode === 'number' ? failed.error.httpStatusCode : undefined
  const reason = tag === undefined ? 'Exa returned no content for this URL.' : `Exa could not retrieve this URL (${tag}).`
  return {
    url: requestedUrl,
    statusCode: httpStatusCode ?? 502,
    body: { kind: 'text', content: reason },
    truncated: false,
  }
}

/**
 * Remove a trailing site footer from extracted page text.
 *
 * Exa's own `excludeSections` is best-effort and does nothing on some sites, so
 * the footer of a page like the Laravel docs still reaches the model and costs
 * context for no information. This trims it only on strong evidence, because a
 * wrong cut would delete real content:
 *
 * 1. a copyright line exists in the last half of the document;
 * 2. at least six non-empty lines follow it;
 * 3. at least 80% of those lines are short (link lists, not prose);
 * 4. the removed part is at most 40% of the document.
 *
 * A page that fails any test is returned unchanged.
 *
 * @param {string} text - extracted page text.
 * @returns {string} the text without an obvious trailing footer.
 */
export function trimTrailingChrome(text) {
  const lines = text.split('\n')
  let copyrightIndex = -1
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    // The line is often a list item (`- © 2026 Laravel`), so a bullet prefix is allowed.
    if (/^\s*(?:[-*]\s+)?(?:©|\(c\)|copyright\b)/iu.test(lines[index])) {
      copyrightIndex = index
      break
    }
  }
  if (copyrightIndex < 0 || copyrightIndex < Math.floor(lines.length * 0.5)) return text
  const tail = lines.slice(copyrightIndex).filter(line => line.trim() !== '')
  if (tail.length < 6) return text
  const short = tail.filter(line => line.trim().length <= 50).length
  if (short / tail.length < 0.8) return text
  const trimmed = lines.slice(0, copyrightIndex).join('\n').trimEnd()
  if (trimmed.length < text.length * 0.6) return text
  return trimmed === '' ? text : trimmed
}

/**
 * Strip Exa's metadata wrapper from a fetched page and return the page text.
 *
 * `web_fetch_exa` normally answers with a `# Title` heading and a `URL:` line
 * followed by a blank line. Some responses use the search block layout instead.
 * Both wrappers are only recognised at the very start of the payload, so page
 * text that merely looks like one is never cut: a front-matter or citation
 * listing inside the body keeps every character.
 *
 * @param {string} text - the tool result text.
 * @returns {string} the page content with the wrapper removed.
 */
export function extractFetchedBody(text) {
  const trimmed = text.trim()
  if (trimmed === '') return ''

  const block = /^Title: [^\n]*\nURL: [^\n]*(?:\n(?:Published|Author): [^\n]*)*\nHighlights:(?:\n|$)/.exec(trimmed)
  if (block !== null) {
    // Everything after the single header is the page. An empty remainder means
    // Exa produced no page text — never that the header itself is the content.
    return stripSkipLink(trimmed.slice(block[0].length).trim())
  }

  const lines = trimmed.split('\n')
  const headingAt = lines[0]?.startsWith('# ') === true ? 1 : 0
  // The wrapper's `URL:` line is always followed by a blank line; requiring it
  // keeps a page that opens with its own `URL:` text intact.
  if (lines[headingAt]?.startsWith('URL: ') && (lines[headingAt + 1] ?? '').trim() === '') {
    const body = lines.slice(headingAt + 2).join('\n').trim()
    if (body !== '') return stripSkipLink(body)
  }

  return stripSkipLink(trimmed)
}

/**
 * Parse a tool result that may be a JSON document rather than the block layout.
 * `web_search_advanced_exa` answers with the REST response shape as text.
 * @param {string} value - the tool result text.
 * @returns {unknown} the parsed object, or `undefined` when it is not JSON.
 */
export function tryParseJson(value) {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    const parsed = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Extract the text blocks of one MCP `tools/call` result.
 * @param {unknown} result - the JSON-RPC result member.
 * @returns {string} the concatenated text content.
 */
function mcpResultText(result) {
  const content = Array.isArray(result?.content) ? result.content : []
  const parts = []
  for (const item of content) {
    if (item !== null && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') {
      parts.push(item.text)
    }
  }
  return parts.join('\n\n').trim()
}

/**
 * Parse a streamable-HTTP MCP response body into its JSON-RPC messages.
 * The endpoint answers `text/event-stream`; a plain JSON body is accepted too.
 * @param {string} text - the raw body.
 * @param {string | null} contentType - the response's content type.
 * @returns {Array<object>} every JSON-RPC message found.
 */
export function parseMcpBody(text, contentType) {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const looksLikeEvents = (contentType ?? '').includes('text/event-stream')
    || trimmed.startsWith('event:')
    || trimmed.startsWith('data:')
  if (looksLikeEvents) {
    const messages = []
    for (const block of trimmed.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice('data:'.length).trim())
        .join('\n')
      if (data === '') continue
      try {
        messages.push(JSON.parse(data))
      } catch {
        // A partial or non-JSON event is not a message this client can use.
      }
    }
    return messages
  }
  try {
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

/**
 * Clamp a requested source count into Exa's supported range.
 * @param {number | undefined} requested - the seam's requested maximum, when it sent one.
 * @param {number} fallback - the deployment default.
 * @returns {number} a result count Exa accepts.
 */
export function clampMaxResults(requested, fallback) {
  const value = typeof requested === 'number' && Number.isFinite(requested) ? Math.trunc(requested) : fallback
  return Math.min(Math.max(value, 1), EXA_MAX_RESULTS)
}

/**
 * The Exa-backed provider pair.
 */
export class ExaWebProvider {
  /**
   * @param {object} options - provider wiring.
   * @param {() => Promise<string | undefined>} options.resolveApiKey - resolves the key per operation.
   * @param {string} options.apiBaseURL - REST origin.
   * @param {string} options.mcpEndpoint - hosted MCP endpoint.
   * @param {'auto' | 'rest' | 'mcp'} options.transport - how to pick a path.
   * @param {string} options.searchType - Exa search mode for the REST path.
   * @param {string} options.category - forced Exa category, or an empty string for none.
   * @param {boolean} options.summaries - ask Exa for a generated summary of each result.
   * @param {string[]} options.excludeSections - page sections the REST fetch drops.
   * @param {string} options.textVerbosity - REST fetch text rendering.
   * @param {number} options.maxResults - source cap when the request omits one.
   * @param {number} options.maxBodyChars - fetch body budget in characters.
   * @param {number} options.timeoutMs - per-request budget in milliseconds.
   */
  constructor(options) {
    this.options = options
  }

  /**
   * Decide the path for one operation. The key is re-read every time so a key
   * saved in the settings card reaches the next call without a restart.
   * @returns {Promise<{ mode: 'rest', apiKey: string } | { mode: 'mcp' }>} the resolved transport.
   */
  async #transport() {
    const { transport } = this.options
    if (transport === 'mcp') return { mode: 'mcp' }
    let apiKey
    try {
      apiKey = await this.options.resolveApiKey()
    } catch (error) {
      if (transport === 'rest') {
        throw new ExaError('EXA_CREDENTIAL_UNREADABLE', 'The Exa API key could not be read from the credential store.', { cause: error })
      }
      return { mode: 'mcp' }
    }
    if (typeof apiKey === 'string' && apiKey.trim() !== '') return { mode: 'rest', apiKey: apiKey.trim() }
    if (transport === 'rest') {
      throw new ExaError('EXA_API_KEY_MISSING', `No Exa API key is configured. Set ${EXA_API_KEY_REF} in the Exa plugin settings, or allow the keyless transport.`)
    }
    return { mode: 'mcp' }
  }

  /**
   * Whether this provider can authenticate the operation it will select.
   * Makes no network call: the seam's `ready()` contract forbids one.
   * @returns {Promise<boolean>} false only when the REST path is forced and no key exists.
   */
  async usable() {
    if (this.options.transport !== 'rest') return true
    try {
      const apiKey = await this.options.resolveApiKey()
      return typeof apiKey === 'string' && apiKey.trim() !== ''
    } catch {
      return false
    }
  }

  /**
   * Run one search through whichever path the transport selected.
   * @param {{ query: string, maxResults?: number }} request - the seam's search request.
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<{ sources: Array<object>, truncated: boolean }>} the seam's search result.
   */
  async search(request, signal) {
    const maxResults = this.#maxResults(request.maxResults)
    const transport = await this.#transport()
    return transport.mode === 'rest'
      ? this.#searchRest(request.query, maxResults, transport.apiKey, signal)
      : this.#searchMcp(request.query, maxResults, signal)
  }

  /**
   * Retrieve one URL through whichever path the transport selected.
   * @param {{ url: string }} request - the seam's fetch request.
   * @param {AbortSignal} [signal] - caller cancellation.
   * @returns {Promise<{ url: string, statusCode: number, body: { kind: 'text', content: string }, truncated: boolean }>}
   *   the seam's fetch result.
   */
  async fetch(request, signal) {
    const transport = await this.#transport()
    const result = transport.mode === 'rest'
      ? await this.#fetchRest(request.url, transport.apiKey, signal)
      : await this.#fetchMcp(request.url, signal)
    return this.#finalizeFetch(result)
  }

  /**
   * Apply the optional trailing-footer trim to one fetch result.
   * @param {object} result - the mapped fetch result.
   * @returns {object} the result, with its body shortened when a footer was found.
   */
  #finalizeFetch(result) {
    if (this.options.trimFooter !== true) return result
    const content = trimTrailingChrome(result.body.content)
    if (content === result.body.content) return result
    return { ...result, body: { kind: result.body.kind, content } }
  }

  /**
   * Clamp the requested cap into Exa's supported range.
   * @param {number | undefined} requested - the seam's requested maximum.
   * @returns {number} a usable result count.
   */
  #maxResults(requested) {
    return clampMaxResults(requested, this.options.maxResults)
  }

  /**
   * POST a JSON request to the REST API and return the parsed body.
   * @param {string} path - `/search` or `/contents`.
   * @param {object} body - the request payload.
   * @param {string} apiKey - the resolved key.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @param {number} [attempt] - retry counter, used for the rate-limit retry.
   * @returns {Promise<unknown>} the parsed body of a successful response.
   */
  async #post(path, body, apiKey, signal, attempt = 0) {
    let response
    try {
      response = await fetch(`${this.options.apiBaseURL}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify(body),
        signal: deadline(signal, this.options.timeoutMs),
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error?.name === 'TimeoutError') {
        throw new ExaError('EXA_TIMEOUT', `The Exa request did not finish within ${this.options.timeoutMs} ms.`, { cause: error })
      }
      throw new ExaError('EXA_UNREACHABLE', 'The Exa API could not be reached.', { cause: error })
    }
    if (!response.ok) {
      // One retry absorbs a short rate-limit window; a second 429 is reported so
      // the caller learns the limit is real rather than watching a silent stall.
      if (response.status === 429 && attempt === 0 && signal?.aborted !== true) {
        const header = response.headers.get('retry-after')
        const seconds = header === null ? Number.NaN : Number(header)
        const waitMs = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 5_000) : 1_000
        await new Promise(resolve => { setTimeout(resolve, waitMs) })
        return this.#post(path, body, apiKey, signal, 1)
      }
      const payload = await readJson(response).catch(() => undefined)
      throw new ExaError('EXA_HTTP_ERROR', describeRestFailure(response, payload), { status: response.status })
    }
    let payload
    try {
      payload = await readJson(response)
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error?.name === 'TimeoutError') {
        throw new ExaError('EXA_TIMEOUT', `The Exa response did not finish arriving within ${this.options.timeoutMs} ms.`, { cause: error })
      }
      throw error
    }
    if (payload === undefined) {
      throw new ExaError('EXA_BAD_RESPONSE', 'The Exa API returned a response that is not JSON.')
    }
    return payload
  }

  /**
   * REST search path.
   * @param {string} query - the user query.
   * @param {number} maxResults - the source cap.
   * @param {string} apiKey - the resolved key.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<{ sources: Array<object>, truncated: boolean }>} the mapped result.
   */
  async #searchRest(query, maxResults, apiKey, signal) {
    // `summary` asks Exa for a query-focused prose summary of each result; the
    // highlights stay so a compact verbatim excerpt is still available.
    const contents = {
      highlights: true,
      ...this.options.summaries === true ? { summary: { query } } : {},
    }
    const payload = await this.#post('/search', {
      query,
      type: this.options.searchType,
      numResults: maxResults,
      ...this.options.category === '' ? {} : { category: this.options.category },
      contents,
    }, apiKey, signal)
    return mapRestSearch(payload, maxResults)
  }

  /**
   * REST contents path.
   * @param {string} url - the target URL.
   * @param {string} apiKey - the resolved key.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} the mapped fetch result.
   */
  async #fetchRest(url, apiKey, signal) {
    const sections = this.options.excludeSections
    const budget = { maxCharacters: this.options.maxBodyChars + 1, verbosity: this.options.textVerbosity }
    const first = mapRestContent(
      await this.#post('/contents', {
        urls: [url],
        text: sections.length === 0 ? budget : { ...budget, excludeSections: sections },
      }, apiKey, signal),
      url,
      this.options.maxBodyChars,
    )
    // Section classification is best-effort: if the filter removed the whole
    // page, ask once more unfiltered instead of reporting an empty document.
    if (first.body.content.trim() !== '' || sections.length === 0) return first
    return mapRestContent(
      await this.#post('/contents', { urls: [url], text: budget }, apiKey, signal),
      url,
      this.options.maxBodyChars,
    )
  }

  /**
   * Perform one JSON-RPC exchange over the streamable-HTTP MCP transport.
   * @param {{ sessionId?: string }} state - mutable session state across the handshake.
   * @param {object} message - the JSON-RPC message to send.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<Array<object>>} the response messages.
   */
  async #mcpRpc(state, message, signal) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (state.sessionId !== undefined) headers['mcp-session-id'] = state.sessionId
    let response
    try {
      response = await fetch(this.options.mcpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(message),
        signal: deadline(signal, this.options.timeoutMs),
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error?.name === 'TimeoutError') {
        throw new ExaError('EXA_MCP_TIMEOUT', `Exa's keyless endpoint did not answer within ${this.options.timeoutMs} ms.`, { cause: error })
      }
      throw new ExaError('EXA_MCP_UNREACHABLE', "Exa's keyless search endpoint could not be reached. Add an API key to use the REST path instead.", { cause: error })
    }
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId !== null) state.sessionId = sessionId
    let text
    try {
      text = await response.text()
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error?.name === 'TimeoutError') {
        throw new ExaError('EXA_MCP_TIMEOUT', `Exa's keyless endpoint did not answer within ${this.options.timeoutMs} ms.`, { cause: error })
      }
      throw new ExaError('EXA_MCP_BAD_RESPONSE', "Exa's keyless response could not be read.", { cause: error })
    }
    if (!response.ok) {
      const hint = response.status === 403
        ? ' Keyless access needs a direct IPv4 connection; add an API key if this network is proxied or IPv6-only.'
        : ''
      throw new ExaError('EXA_MCP_HTTP_ERROR', `Exa's keyless endpoint returned HTTP ${response.status}.${hint}`, { status: response.status })
    }
    return parseMcpBody(text, response.headers.get('content-type'))
  }

  /**
   * Open a session and run one hosted-MCP tool call.
   * @param {string} toolName - the MCP tool to call.
   * @param {object} args - its arguments.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<string>} the tool result text.
   */
  async #mcpTool(toolName, args, signal) {
    const state = {}
    const init = await this.#mcpRpc(state, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: EXA_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'dsh-exa-web-search', version: '0.1.0' },
      },
    }, signal)
    const initError = init.find(message => message.error !== undefined)
    if (initError !== undefined) {
      throw new ExaError('EXA_MCP_INIT_FAILED', `Exa's keyless endpoint rejected the session: ${describeJsonRpcError(initError.error)}`)
    }
    await this.#mcpRpc(state, { jsonrpc: '2.0', method: 'notifications/initialized' }, signal)
    const messages = await this.#mcpRpc(state, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }, signal)
    const response = messages.find(message => message.id === 2 && (message.result !== undefined || message.error !== undefined))
    if (response === undefined) {
      throw new ExaError('EXA_MCP_EMPTY', `Exa's keyless endpoint returned no result for ${toolName}.`)
    }
    if (response.error !== undefined) {
      throw new ExaError('EXA_MCP_TOOL_ERROR', `Exa rejected ${toolName}: ${describeJsonRpcError(response.error)}`)
    }
    if (response.result?.isError === true) {
      const detail = mcpResultText(response.result)
      // Exa's own advice for this failure is to paste a key into the MCP URL,
      // which is not how a DSH provider is configured; point at the real control.
      if (/rate limit|too many requests|\b429\b/iu.test(detail)) {
        throw new ExaError(
          'EXA_MCP_RATE_LIMIT',
          "Exa's free keyless rate limit is exhausted. Add an Exa API key on the Exa plugin page (Plugins → Exa web search) to use your own allowance, or wait for the limit to reset.",
        )
      }
      throw new ExaError('EXA_MCP_TOOL_ERROR', `Exa reported a failure for ${toolName}: ${detail.slice(0, 400)}`)
    }
    return mcpResultText(response.result)
  }

  /**
   * Keyless search path.
   * @param {string} query - the user query.
   * @param {number} maxResults - the source cap.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<{ sources: Array<object>, truncated: boolean }>} the mapped result.
   */
  async #searchMcp(query, maxResults, signal) {
    let text
    try {
      // The advanced tool returns the REST response shape, so one mapper serves
      // both transports, and it is the only keyless path that can ask Exa for a
      // generated summary.
      text = await this.#mcpTool('web_search_advanced_exa', {
        query,
        numResults: maxResults,
        enableHighlights: true,
        ...this.options.category === '' ? {} : { category: this.options.category },
        ...this.options.summaries === true ? { enableSummary: true, summaryQuery: query } : {},
      }, signal)
    } catch (error) {
      // An endpoint configured with its own `tools` list may omit the advanced
      // tool; the basic one is still there, so degrade instead of failing.
      if (error?.code !== 'EXA_MCP_TOOL_ERROR' || !/unknown tool|no such tool|not found/iu.test(error.message)) throw error
      text = await this.#mcpTool('web_search_exa', { query, numResults: maxResults, objective: query }, signal)
    }

    const structured = tryParseJson(text)
    if (structured !== undefined) return mapRestSearch(structured, maxResults)

    const blocks = splitResultBlocks(text)
    const usable = []
    for (const block of blocks) {
      const parsed = parseResultBlock(block)
      const source = toSource({
        url: parsed.url,
        title: parsed.title,
        snippet: excerptOf(parsed.body, 280),
        summary: excerptOf(parsed.body, 4000),
        publishedAt: parsed.publishedAt,
      })
      if (source !== undefined) usable.push(source)
    }
    return { sources: usable.slice(0, maxResults), truncated: usable.length > maxResults }
  }

  /**
   * Keyless fetch path.
   * @param {string} url - the target URL.
   * @param {AbortSignal | undefined} signal - caller cancellation.
   * @returns {Promise<object>} the mapped fetch result.
   */
  async #fetchMcp(url, signal) {
    const text = await this.#mcpTool('web_fetch_exa', { urls: [url], maxCharacters: this.options.maxBodyChars + 1 }, signal)
    const body = extractFetchedBody(text)
    if (body === '') {
      return { url, statusCode: 502, body: { kind: 'text', content: 'Exa returned no content for this URL.' }, truncated: false }
    }
    const truncated = body.length > this.options.maxBodyChars
    return {
      url,
      statusCode: 200,
      body: { kind: 'text', content: truncated ? body.slice(0, this.options.maxBodyChars) : body },
      truncated,
    }
  }
}

/**
 * Render one JSON-RPC error member for an error message.
 * @param {unknown} error - the `error` member.
 * @returns {string} a usable description.
 */
function describeJsonRpcError(error) {
  if (error === null || typeof error !== 'object') return 'unknown error'
  const message = typeof error.message === 'string' ? error.message : undefined
  const code = typeof error.code === 'number' || typeof error.code === 'string' ? String(error.code) : undefined
  if (message !== undefined && code !== undefined) return `${message} (${code})`
  return message ?? code ?? 'unknown error'
}
