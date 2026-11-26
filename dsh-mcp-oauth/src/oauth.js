/**
 * OAuth 2.1 worker for an MCP server: RFC 9728 protected-resource discovery,
 * RFC 8414 / OIDC authorization-server metadata, PKCE S256, the loopback
 * authorization-code flow, and refresh-token rotation.
 *
 * The module is transport-agnostic: every network call goes through an injected
 * `fetchImpl` (global `fetch` in production, a fake client in tests), and the
 * browser launch goes through `openBrowser`. Responses are never logged; only
 * classification codes leave this module.
 *
 * @module dsh-mcp-oauth/oauth
 */

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { McpOAuthError, ERROR_CODES as E, describeNetworkError } from './errors.js'

const DEFAULT_NETWORK_TIMEOUT_MS = 20_000
const MCP_PROTOCOL_VERSION = '2025-06-18'

/**
 * Build one PKCE verifier/challenge pair (S256).
 * @param {number} [byteLength] - entropy of the verifier.
 * @returns {{verifier: string, challenge: string, method: 'S256'}}
 */
export function createPkce(byteLength = 32) {
  const verifier = randomBytes(byteLength).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge, method: 'S256' }
}

/**
 * Create an unpredictable OAuth `state` value.
 * @returns {string} base64url state.
 */
export function createState() {
  return randomBytes(16).toString('base64url')
}

/**
 * Refuse plaintext endpoints unless the caller explicitly allows them (tests).
 * @param {string} value - candidate URL.
 * @param {string} label - field name for the error.
 * @param {boolean} allowInsecureHttp - test-only escape hatch.
 */
function assertSecureUrl(value, label, allowInsecureHttp) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new McpOAuthError(E.DISCOVERY_FAILED, `${label} "${value}" is not a valid URL`)
  }
  if (url.protocol === 'https:') return
  if (url.protocol === 'http:' && allowInsecureHttp) return
  throw new McpOAuthError(E.DISCOVERY_FAILED, `${label} must use https: ${value}`)
}

/**
 * One JSON HTTP call with a bounded timeout and no response-body logging.
 * @param {string} url - target.
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, init?: RequestInit, signal?: AbortSignal}} [options]
 * @returns {Promise<{status: number, headers: Headers, json: any, text: string}>}
 */
async function fetchJson(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  let response
  try {
    response = await fetchImpl(url, { ...options.init, signal })
  } catch (error) {
    throw new McpOAuthError(
      E.SERVER_UNREACHABLE,
      `не удалось связаться с ${url}: ${describeNetworkError(error)}`,
      { cause: error },
    )
  }
  const text = await response.text()
  let json
  try {
    json = text.length === 0 ? undefined : JSON.parse(text)
  } catch {
    json = undefined
  }
  return { status: response.status, headers: response.headers, json, text }
}

/**
 * Parse `resource_metadata` out of a WWW-Authenticate challenge.
 * @param {string | null} header - the challenge header.
 * @returns {string | undefined} the metadata URL.
 */
export function resourceMetadataFromChallenge(header) {
  if (typeof header !== 'string') return undefined
  const match = /resource_metadata\s*=\s*"([^"]+)"/iu.exec(header)
  return match?.[1]
}

/**
 * RFC 9728 default metadata location for a server URL.
 * @param {string} serverUrl - MCP endpoint.
 * @returns {string} `origin/.well-known/oauth-protected-resource<path>`
 */
export function defaultResourceMetadataUrl(serverUrl) {
  const url = new URL(serverUrl)
  const path = url.pathname.replace(/\/+$/u, '')
  return `${url.origin}/.well-known/oauth-protected-resource${path}`
}

/**
 * Probe the MCP endpoint without a token to learn where its metadata lives.
 * @param {string} serverUrl - MCP endpoint.
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal}} [options]
 * @returns {Promise<{resourceMetadataUrl?: string, challenge?: string, status: number}>}
 */
export async function probeResource(serverUrl, options = {}) {
  const probe = await fetchJson(serverUrl, {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'dsh-mcp-oauth', version: '0.1.0' },
        },
      }),
    },
  })
  const challenge = probe.headers.get('www-authenticate') ?? undefined
  const resourceMetadataUrl = resourceMetadataFromChallenge(challenge)
  return { resourceMetadataUrl, challenge, status: probe.status }
}

/**
 * Candidate locations for authorization-server metadata (RFC 8414 + OIDC).
 * @param {string} issuer - issuer from the protected-resource metadata.
 * @returns {string[]} ordered, de-duplicated candidates.
 */
export function authorizationServerMetadataUrls(issuer) {
  const url = new URL(issuer)
  const path = url.pathname.replace(/\/+$/u, '')
  const suffix = path === '' ? '' : path
  const candidates = [
    `${url.origin}/.well-known/oauth-authorization-server${suffix}`,
    `${url.origin}${suffix}/.well-known/oauth-authorization-server`,
    `${url.origin}/.well-known/openid-configuration${suffix}`,
    `${url.origin}${suffix}/.well-known/openid-configuration`,
  ]
  return [...new Set(candidates)]
}

/**
 * Discover the authorization server for one MCP endpoint.
 *
 * Order: probe 401 → `resource_metadata` → `authorization_servers[0]` → AS
 * metadata. Only discovery-safe information is retained; nothing secret exists
 * at this stage.
 *
 * @param {{serverUrl: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *   resourceMetadataUrl?: string, authorizationServer?: string,
 *   allowInsecureHttp?: boolean, signal?: AbortSignal}} options
 * @returns {Promise<{issuer: string, resource: string, authorizationEndpoint: string,
 *   tokenEndpoint: string, scopesSupported?: string[], codeChallengeMethods?: string[]}>}
 */
export async function discoverAuthorizationServer(options) {
  const allowInsecureHttp = options.allowInsecureHttp === true
  assertSecureUrl(options.serverUrl, 'MCP url', allowInsecureHttp)

  let resourceMetadataUrl = options.resourceMetadataUrl
  let resourceMetadata
  if (resourceMetadataUrl !== undefined) {
    const fetched = await fetchJson(resourceMetadataUrl, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (fetched.status !== 200 || fetched.json === undefined) {
      throw new McpOAuthError(E.DISCOVERY_FAILED, `resource metadata ${resourceMetadataUrl} answered HTTP ${fetched.status}`)
    }
    resourceMetadata = fetched.json
  } else {
    const probe = await probeResource(options.serverUrl, options)
    if (probe.status === 200) {
      throw new McpOAuthError(E.DISCOVERY_FAILED, `MCP-сервер ${options.serverUrl} доступен без токена; OAuth не требуется`)
    }
    resourceMetadataUrl = probe.resourceMetadataUrl ?? defaultResourceMetadataUrl(options.serverUrl)
    const fetched = await fetchJson(resourceMetadataUrl, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (fetched.status !== 200 || fetched.json === undefined) {
      const hint = probe.status === 401
        ? 'MCP-сервер ответил 401, но metadata защищённого ресурса недоступна'
        : `MCP-сервер ответил HTTP ${probe.status}`
      throw new McpOAuthError(E.DISCOVERY_FAILED, `${hint}; проверен ${resourceMetadataUrl}`)
    }
    resourceMetadata = fetched.json
  }

  const servers = Array.isArray(resourceMetadata?.authorization_servers)
    ? resourceMetadata.authorization_servers.filter((value) => typeof value === 'string')
    : []
  const issuer = options.authorizationServer ?? servers[0]
  if (typeof issuer !== 'string' || issuer.length === 0) {
    throw new McpOAuthError(E.DISCOVERY_FAILED, 'metadata защищённого ресурса не назвала authorization server')
  }
  assertSecureUrl(issuer, 'authorization server', allowInsecureHttp)

  let metadata
  let usedUrl
  const failures = []
  for (const candidate of authorizationServerMetadataUrls(issuer)) {
    assertSecureUrl(candidate, 'authorization server metadata', allowInsecureHttp)
    const fetched = await fetchJson(candidate, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    if (fetched.status === 200 && typeof fetched.json === 'object' && fetched.json !== null) {
      metadata = fetched.json
      usedUrl = candidate
      break
    }
    failures.push(`${candidate} → HTTP ${fetched.status}`)
  }
  if (metadata === undefined) {
    throw new McpOAuthError(
      E.DISCOVERY_FAILED,
      `не удалось получить metadata authorization server ${issuer}: ${failures.join('; ')}`,
    )
  }

  const authorizationEndpoint = metadata.authorization_endpoint
  const tokenEndpoint = metadata.token_endpoint
  if (typeof authorizationEndpoint !== 'string' || typeof tokenEndpoint !== 'string') {
    throw new McpOAuthError(E.DISCOVERY_FAILED, `metadata ${usedUrl} не содержит authorization_endpoint и token_endpoint`)
  }
  assertSecureUrl(authorizationEndpoint, 'authorization_endpoint', allowInsecureHttp)
  assertSecureUrl(tokenEndpoint, 'token_endpoint', allowInsecureHttp)

  // RFC 8414 §3.3: the metadata issuer must match the identifier we discovered.
  if (typeof metadata.issuer === 'string') {
    const expected = normalizeUrl(issuer)
    const actual = normalizeUrl(metadata.issuer)
    if (expected !== actual) {
      throw new McpOAuthError(
        E.DISCOVERY_FAILED,
        `metadata issuer "${metadata.issuer}" не совпадает с "${issuer}" (RFC 8414 §3.3)`,
      )
    }
  }

  const methods = Array.isArray(metadata.code_challenge_methods_supported)
    ? metadata.code_challenge_methods_supported.filter((value) => typeof value === 'string')
    : undefined
  if (methods !== undefined && !methods.includes('S256')) {
    throw new McpOAuthError(E.DISCOVERY_FAILED, 'authorization server не поддерживает PKCE S256')
  }

  return {
    issuer,
    resource: typeof resourceMetadata?.resource === 'string' ? resourceMetadata.resource : options.serverUrl,
    authorizationEndpoint,
    tokenEndpoint,
    scopesSupported: Array.isArray(metadata.scopes_supported)
      ? metadata.scopes_supported.filter((value) => typeof value === 'string')
      : undefined,
    codeChallengeMethods: methods,
  }
}

/**
 * Compare two URLs without a trailing slash.
 * @param {string} value - URL.
 * @returns {string} normalized text.
 */
function normalizeUrl(value) {
  return value.replace(/\/+$/u, '')
}

/**
 * Build the authorization request URL with PKCE and the RFC 8707 resource.
 * @param {{authorizationEndpoint: string, clientId: string, redirectUri: string,
 *   scopes?: readonly string[], state: string, codeChallenge: string, resource?: string,
 *   extraParams?: Record<string, string>}} request
 * @returns {string} the URL to open in the browser.
 */
export function buildAuthorizationUrl(request) {
  const url = new URL(request.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', request.clientId)
  url.searchParams.set('redirect_uri', request.redirectUri)
  if (request.scopes !== undefined && request.scopes.length > 0) {
    url.searchParams.set('scope', request.scopes.join(' '))
  }
  url.searchParams.set('state', request.state)
  url.searchParams.set('code_challenge', request.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (request.resource !== undefined) url.searchParams.set('resource', request.resource)
  for (const [key, value] of Object.entries(request.extraParams ?? {})) url.searchParams.set(key, value)
  return url.toString()
}

/**
 * Minimal HTML page shown in the browser after the loopback callback.
 * @param {string} title - page heading.
 * @param {string} detail - one line of detail.
 * @returns {string} self-contained HTML.
 */
function resultPage(title, detail) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:#0f1115;color:#e8eaed}
main{max-width:34rem;padding:2rem;text-align:center}h1{font-size:1.1rem;margin:0 0 .5rem}p{margin:0;color:#9aa0a6}</style>
</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`
}

/**
 * Escape text for the small callback page.
 * @param {string} value - text.
 * @returns {string} escaped text.
 */
function escapeHtml(value) {
  return value.replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

/**
 * Start the loopback callback listener on 127.0.0.1.
 *
 * The listener exists only for one login attempt. It validates `state`, answers
 * the browser with a small page and settles `result` once.
 *
 * @param {{port: number, path?: string, expectedState: string, timeoutMs?: number,
 *   host?: string, signal?: AbortSignal}} options
 * @returns {Promise<{redirectUri: string, result: Promise<{code: string} | {error: string, errorDescription?: string}>,
 *   close: () => void, cancel: (reason?: string) => void}>}
 */
export async function startLoopbackCallback(options) {
  const host = options.host ?? '127.0.0.1'
  const path = options.path ?? '/callback'
  const timeoutMs = options.timeoutMs ?? 120_000
  const server = createServer()
  /** @type {(value: {code: string} | {error: string, errorDescription?: string}) => void} */
  let resolveResult
  /** @type {(error: Error) => void} */
  let rejectResult
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })
  let settled = false
  let timer

  const close = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (server.listening) server.close()
    server.closeAllConnections?.()
  }
  const settle = (value) => {
    if (settled) return
    settled = true
    close()
    resolveResult(value)
  }
  const fail = (error) => {
    if (settled) return
    settled = true
    close()
    rejectResult(error)
  }

  server.on('request', (request, response) => {
    const base = `http://${request.headers.host ?? `${host}:${options.port}`}`
    const url = new URL(request.url ?? '/', base)
    if (request.method !== 'GET' || url.pathname !== path) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
      return
    }
    const send = (status, title, detail) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(resultPage(title, detail))
    }
    const state = url.searchParams.get('state')
    if (state !== options.expectedState) {
      send(400, 'Некорректный ответ входа', 'Параметр state не совпал; повторите вход из DSH.')
      return
    }
    const error = url.searchParams.get('error')
    if (error !== null) {
      const description = url.searchParams.get('error_description') ?? undefined
      send(200, 'Вход не выполнен', description === undefined ? error : `${error}: ${description}`)
      settle({ error, ...(description === undefined ? {} : { errorDescription: description }) })
      return
    }
    const code = url.searchParams.get('code')
    if (code === null || code.length === 0) {
      send(400, 'Некорректный ответ входа', 'Authorization code отсутствует; повторите вход из DSH.')
      return
    }
    send(200, 'Вход выполнен', 'Можно закрыть эту вкладку и вернуться в DSH.')
    settle({ code })
  })

  /** @type {Error & {code?: string} | undefined} */
  let listenError
  await new Promise((resolve) => {
    server.listen(options.port, host, () => resolve(undefined))
    server.once('error', (error) => {
      listenError = /** @type {Error & {code?: string}} */ (error)
      resolve(undefined)
    })
  })
  if (listenError !== undefined) {
    // No caller can observe `result` yet; never leave it rejected.
    result.catch(() => {})
    close()
    if (listenError.code === 'EADDRINUSE') {
      throw new McpOAuthError(E.PORT_BUSY, `loopback-порт ${options.port} занят`, { cause: listenError })
    }
    throw new McpOAuthError(
      E.SERVER_UNREACHABLE,
      `не удалось открыть loopback-порт ${options.port}: ${describeNetworkError(listenError)}`,
      { cause: listenError },
    )
  }
  // A late socket error must not crash the Host; the timer still bounds the wait.
  server.on('error', () => {})

  timer = setTimeout(() => {
    fail(new McpOAuthError(E.LOGIN_TIMEOUT, `браузер не вернул код авторизации за ${Math.round(timeoutMs / 1000)} с`))
  }, timeoutMs)
  timer.unref?.()

  const onAbort = () => fail(new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён вызывающей стороной'))
  options.signal?.addEventListener('abort', onAbort, { once: true })

  return {
    redirectUri: `http://${host}:${options.port}${path}`,
    result,
    close,
    cancel: (reason = 'вход отменён') => fail(new McpOAuthError(E.LOGIN_CANCELLED, reason)),
  }
}

/**
 * POST a token request and classify a refusal into a stable error code.
 * @param {{tokenEndpoint: string, form: Record<string, string>, fetchImpl?: typeof fetch,
 *   timeoutMs?: number, allowInsecureHttp?: boolean, phase: 'authorization_code' | 'refresh_token',
 *   signal?: AbortSignal}} request
 * @returns {Promise<Record<string, any>>} the token response.
 */
export async function requestToken(request) {
  assertSecureUrl(request.tokenEndpoint, 'token_endpoint', request.allowInsecureHttp === true)
  const timeout = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS)
  const signal = request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout])
  /** @type {Response} */
  let response
  try {
    response = await (request.fetchImpl ?? fetch)(request.tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(request.form).toString(),
      signal,
    })
  } catch (error) {
    throw new McpOAuthError(
      E.SERVER_UNREACHABLE,
      `token endpoint недоступен: ${describeNetworkError(error)}`,
      { cause: error },
    )
  }
  const text = await response.text()
  let json
  try {
    json = text.length === 0 ? undefined : JSON.parse(text)
  } catch {
    json = undefined
  }
  if (response.ok && typeof json === 'object' && json !== null && typeof json.access_token === 'string') {
    return json
  }
  const oauthError = typeof json?.error === 'string' ? json.error : undefined
  throw classifyTokenFailure({
    phase: request.phase,
    status: response.status,
    oauthError,
    description: typeof json?.error_description === 'string' ? json.error_description : undefined,
  })
}

/**
 * Translate a token-endpoint refusal into the requirement's distinct states.
 * @param {{phase: 'authorization_code' | 'refresh_token', status: number,
 *   oauthError?: string, description?: string}} failure
 * @returns {McpOAuthError} classified error.
 */
export function classifyTokenFailure(failure) {
  const detail = failure.oauthError === undefined ? `HTTP ${failure.status}` : `${failure.oauthError} (HTTP ${failure.status})`
  if (failure.oauthError === 'invalid_client' || failure.oauthError === 'unauthorized_client') {
    return new McpOAuthError(
      E.CLIENT_REVOKED,
      `OAuth-клиент отклонён: ${detail}`,
      { status: failure.status, oauthError: failure.oauthError },
    )
  }
  if (failure.oauthError === 'invalid_grant' && failure.phase === 'refresh_token') {
    return new McpOAuthError(
      E.REFRESH_EXPIRED,
      `refresh-токен истёк или отозван: ${detail}`,
      { status: failure.status, oauthError: failure.oauthError },
    )
  }
  if (failure.oauthError === 'invalid_grant') {
    return new McpOAuthError(
      E.TOKEN_ERROR,
      `authorization code отклонён: ${detail}`,
      { status: failure.status, oauthError: failure.oauthError },
    )
  }
  if (failure.status >= 500) {
    return new McpOAuthError(
      E.SERVER_UNREACHABLE,
      `token endpoint ответил HTTP ${failure.status}`,
      { status: failure.status },
    )
  }
  return new McpOAuthError(
    E.TOKEN_ERROR,
    `token endpoint отказал: ${detail}${failure.description === undefined ? '' : ` — ${failure.description}`}`,
    { status: failure.status, oauthError: failure.oauthError },
  )
}

/**
 * Normalize a token response into the stored grant shape.
 * Refresh responses may omit `refresh_token`; the previous one is kept.
 * @param {Record<string, any>} json - token response.
 * @param {{previous?: Record<string, any>, issuer: string, clientId: string, now?: number}} context
 * @returns {Record<string, unknown>} the payload for the Keychain.
 */
export function normalizeTokenResponse(json, context) {
  const now = context.now ?? Date.now()
  const expiresIn = Number(json.expires_in)
  const refreshToken = typeof json.refresh_token === 'string' && json.refresh_token.length > 0
    ? json.refresh_token
    : context.previous?.refreshToken ?? undefined
  return {
    v: 1,
    issuer: context.issuer,
    clientId: context.clientId,
    accessToken: json.access_token,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    tokenType: typeof json.token_type === 'string' ? json.token_type : 'Bearer',
    ...(typeof json.scope === 'string' ? { scope: json.scope } : context.previous?.scope === undefined ? {} : { scope: context.previous.scope }),
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : (context.previous?.expiresAt ?? null),
    obtainedAt: now,
  }
}

/**
 * Exchange an authorization code for tokens.
 * @param {{tokenEndpoint: string, clientId: string, code: string, codeVerifier: string,
 *   redirectUri: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *   allowInsecureHttp?: boolean, signal?: AbortSignal}} request
 * @returns {Promise<Record<string, any>>}
 */
export function exchangeCode(request) {
  return requestToken({
    tokenEndpoint: request.tokenEndpoint,
    fetchImpl: request.fetchImpl,
    timeoutMs: request.timeoutMs,
    allowInsecureHttp: request.allowInsecureHttp,
    signal: request.signal,
    phase: 'authorization_code',
    form: {
      grant_type: 'authorization_code',
      client_id: request.clientId,
      code: request.code,
      code_verifier: request.codeVerifier,
      redirect_uri: request.redirectUri,
    },
  })
}

/**
 * Refresh the access token.
 * @param {{tokenEndpoint: string, clientId: string, refreshToken: string,
 *   fetchImpl?: typeof fetch, timeoutMs?: number, allowInsecureHttp?: boolean,
 *   signal?: AbortSignal}} request
 * @returns {Promise<Record<string, any>>}
 */
export function refreshAccessToken(request) {
  return requestToken({
    tokenEndpoint: request.tokenEndpoint,
    fetchImpl: request.fetchImpl,
    timeoutMs: request.timeoutMs,
    allowInsecureHttp: request.allowInsecureHttp,
    signal: request.signal,
    phase: 'refresh_token',
    form: {
      grant_type: 'refresh_token',
      client_id: request.clientId,
      refresh_token: request.refreshToken,
    },
  })
}

/**
 * Open a URL in the user's default browser.
 * @param {string} url - URL to open.
 * @param {{command?: string, spawnImpl?: typeof spawn}} [options] - overrides for
 *   non-macOS launchers and tests.
 */
export function openBrowser(url, options = {}) {
  const command = options.command ?? '/usr/bin/open'
  const spawnImpl = options.spawnImpl ?? spawn
  try {
    const child = spawnImpl(command, [url], { stdio: 'ignore', detached: true })
    child.on?.('error', () => {})
    child.unref?.()
  } catch {
    // The authorization URL is also reported in the tool result; a failed
    // launcher must not abort an otherwise valid flow.
  }
}
