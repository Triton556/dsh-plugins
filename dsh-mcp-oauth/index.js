/**
 * MCP OAuth bridge for DeepSeek Harness.
 *
 * One plugin instance owns one MCP server that requires an interactive OAuth 2.1
 * sign-in. It discovers the authorization server (RFC 9728 → RFC 8414),
 * performs the PKCE loopback flow, stores the grant only in the macOS Keychain,
 * refreshes it before expiry, and registers the server's tools as
 * `mcp__<serverName>__<tool>`. A `<serverName>_mcp_auth` tool lets the agent
 * start the sign-in, report its state, or forget it.
 *
 * Endpoint, client id, scopes, callback port and
 * Keychain item are configuration, so the same package serves any MCP server
 * with OAuth.
 *
 * @module dsh-mcp-oauth
 */

import { McpOAuthError, ERROR_CODES as E, isMcpOAuthError } from './src/errors.js'
import { KeychainStore } from './src/keychain.js'
import {
  createPkce,
  createState,
  discoverAuthorizationServer,
  buildAuthorizationUrl,
  startLoopbackCallback,
  exchangeCode,
  refreshAccessToken,
  normalizeTokenResponse,
  openBrowser,
} from './src/oauth.js'
import { McpHttpClient } from './src/mcp.js'
import { SERVER_NAME_PATTERN, createMcpToolDefinition } from './src/tools.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-oauth'

/** Services required by this plugin. */
export const inject = ['tools']

const DEFAULT_CALLBACK_PORT = 8766
const DEFAULT_CALLBACK_PATH = '/callback'
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000
const DEFAULT_REFRESH_SKEW_MS = 60_000
const DEFAULT_LOGIN_TIMEOUT_MS = 120_000
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000
const DEFAULT_KEYCHAIN_SERVICE = 'dsh-mcp-oauth'

/** `serverName` reservations per registration scope. */
const activeServerNames = new WeakMap()

/**
 * Validate and normalize one instance's configuration.
 *
 * The plugin intentionally does not export a Schemastery `Config`: its schema is
 * small and this function produces clearer messages for multi-instance profiles.
 *
 * @param {Record<string, unknown>} [input] - the loader row's config.
 * @returns {Readonly<Record<string, any>>} normalized configuration.
 */
export function resolveConfig(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('mcp-oauth: config must be an object')
  }
  const serverName = input.serverName
  if (typeof serverName !== 'string' || !SERVER_NAME_PATTERN.test(serverName)) {
    throw new TypeError(`mcp-oauth: serverName must match ${String(SERVER_NAME_PATTERN)}`)
  }
  const label = `mcp-oauth(${serverName})`
  const url = input.url
  if (typeof url !== 'string') throw new TypeError(`${label}: url is required`)
  let parsedUrl
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new TypeError(`${label}: url is not a valid URL`)
  }
  if (parsedUrl.username || parsedUrl.password || parsedUrl.hash) throw new TypeError(`${label}: MCP url must omit credentials and fragment`)
  const allowInsecureHttp = input.allowInsecureHttp === true && ['127.0.0.1', '[::1]', 'localhost'].includes(parsedUrl.hostname)
  if (parsedUrl.protocol !== 'https:' && !(allowInsecureHttp && parsedUrl.protocol === 'http:')) {
    throw new TypeError(`${label}: url must use https:`)
  }
  const clientId = input.clientId
  if (typeof clientId !== 'string' || clientId.length === 0) throw new TypeError(`${label}: clientId is required`)

  const scopes = input.scopes === undefined ? ['openid', 'offline_access'] : input.scopes
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((scope) => typeof scope !== 'string' || scope.length === 0)) {
    throw new TypeError(`${label}: scopes must be a non-empty array of strings`)
  }
  const callbackPort = input.callbackPort === undefined ? DEFAULT_CALLBACK_PORT : input.callbackPort
  if (!Number.isInteger(callbackPort) || callbackPort < 1 || callbackPort > 65_535) {
    throw new TypeError(`${label}: callbackPort must be an integer between 1 and 65535`)
  }
  const callbackPath = input.callbackPath === undefined ? DEFAULT_CALLBACK_PATH : input.callbackPath
  if (typeof callbackPath !== 'string' || !/^\/(?!\/)[A-Za-z0-9_./~-]*$/u.test(callbackPath) || new URL(callbackPath, 'http://localhost').pathname !== callbackPath) {
    throw new TypeError(`${label}: callbackPath must start with /`)
  }
  const keychainInput = input.keychain === undefined ? {} : input.keychain
  if (keychainInput === null || typeof keychainInput !== 'object' || Array.isArray(keychainInput)) {
    throw new TypeError(`${label}: keychain must be an object`)
  }
  const keychain = {
    service: keychainInput.service ?? DEFAULT_KEYCHAIN_SERVICE,
    account: keychainInput.account ?? serverName,
    ...(keychainInput.path === undefined ? {} : { path: keychainInput.path }),
  }
  if (typeof keychain.service !== 'string') throw new TypeError(`${label}: keychain.service must be a string`)
  if (typeof keychain.account !== 'string') throw new TypeError(`${label}: keychain.account must be a string`)
  if (keychain.path !== undefined && typeof keychain.path !== 'string') throw new TypeError(`${label}: keychain.path must be a string`)

  const number = (value, fallback, name, { min = 0 } = {}) => {
    if (value === undefined) return fallback
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || !Number.isSafeInteger(value) || value > 2_147_483_647) {
      throw new TypeError(`${label}: ${name} is invalid`)
    }
    return value
  }

  return Object.freeze({
    serverName,
    url,
    clientId,
    scopes: Object.freeze([...scopes]),
    callbackPort,
    callbackPath,
    keychain: Object.freeze(keychain),
    toolCallTimeoutMs: number(input.toolCallTimeoutMs, DEFAULT_TOOL_CALL_TIMEOUT_MS, 'toolCallTimeoutMs', { min: 1 }),
    refreshSkewMs: number(input.refreshSkewMs, DEFAULT_REFRESH_SKEW_MS, 'refreshSkewMs'),
    loginTimeoutMs: number(input.loginTimeoutMs, DEFAULT_LOGIN_TIMEOUT_MS, 'loginTimeoutMs', { min: 1 }),
    startupTimeoutMs: number(input.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS, 'startupTimeoutMs'),
    browserCommand: input.browserCommand === undefined ? '/usr/bin/open' : input.browserCommand,
    ...(typeof input.authServer === 'string' ? { authServer: input.authServer } : {}),
    ...(typeof input.resourceMetadataUrl === 'string' ? { resourceMetadataUrl: input.resourceMetadataUrl } : {}),
    allowInsecureHttp,
  })
}

/**
 * Mount one MCP server with OAuth sign-in.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {Record<string, unknown>} rawConfig - loader row config.
 * @returns {Promise<void>}
 */
export async function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const label = `mcp-oauth(${config.serverName})`
  const endpoint = new URL(config.url)
  const displayUrl = endpoint.origin + endpoint.pathname
  const authToolName = `${config.serverName}_mcp_auth`
  const loginHint = `Вызовите ${authToolName} с action "login".`

  if (process.platform !== 'darwin' && config.keychain.path === undefined) {
    throw new Error(`${label}: macOS Keychain is required for token storage`)
  }

  ctx.effect(() => {
    const owner = ctx.root
    /** @type {Set<string> | undefined} */
    let names = activeServerNames.get(owner)
    if (names === undefined) {
      names = new Set()
      activeServerNames.set(owner, names)
    }
    if (names.has(config.serverName)) {
      throw new Error(`${label}: serverName "${config.serverName}" is already used by another mcp-oauth instance`)
    }
    names.add(config.serverName)
    return () => names.delete(config.serverName)
  }, 'mcp-oauth.serverName')

  const store = new KeychainStore({
    service: config.keychain.service,
    account: config.keychain.account,
    ...(config.keychain.path === undefined ? {} : { keychainPath: config.keychain.path }),
  })
  const lifetime = new AbortController()

  /** @type {'starting' | 'unauthenticated' | 'authenticating' | 'authorized' | 'reauth_required' | 'error'} */
  let state = 'starting'
  /** @type {Record<string, any> | undefined} */
  let tokens
  /** @type {string | undefined} */
  let issuer
  /** @type {McpHttpClient | undefined} */
  let client
  /** @type {Array<() => void>} */
  let toolDisposers = []
  /** @type {Error | undefined} */
  let lastError
  /** @type {{issuer: string, resource: string, authorizationEndpoint: string, tokenEndpoint: string} | undefined} */
  let authorizationServer
  /** @type {Promise<Record<string, any>> | undefined} */
  let refreshPromise
  /** @type {Promise<number> | undefined} */
  let connectPromise
  /** @type {Promise<string> | undefined} */
  let loginPromise
  let loginController
  let logoutPromise

  /**
   * @param {typeof state} next - new state.
   * @param {Error} [error] - cause kept for status and logs.
   */
  function setState(next, error) {
    state = next
    lastError = error
  }

  /**
   * Attach the actionable next step to a classified failure.
   * @param {unknown} error - caught value.
   * @returns {McpOAuthError} an error whose `userMessage` is safe to show.
   */
  function explain(error) {
    const classified = isMcpOAuthError(error)
      ? error
      : new McpOAuthError(E.MCP_ERROR, error instanceof Error ? error.message : 'Ошибка MCP')
    if (classified.hint !== undefined) return classified
    const options = {
      ...(classified.status === undefined ? {} : { status: classified.status }),
      ...(classified.oauthError === undefined ? {} : { oauthError: classified.oauthError }),
    }
    switch (classified.code) {
      case E.UNAUTHORIZED:
      case E.REAUTH_REQUIRED:
        return new McpOAuthError(classified.code, classified.message, { ...options, hint: `Нужен повторный вход: ${loginHint}` })
      case E.REFRESH_EXPIRED:
        return new McpOAuthError(classified.code, classified.message, {
          ...options,
          hint: `Сессия входа больше не действует — нужен повторный вход. ${loginHint}`,
        })
      case E.CLIENT_REVOKED:
        return new McpOAuthError(classified.code, classified.message, {
          ...options,
          hint: 'Обратитесь к администратору OAuth, затем повторите вход.',
        })
      case E.PORT_BUSY:
        return new McpOAuthError(classified.code, classified.message, {
          ...options,
          hint: 'Другой вход уже идёт или порт занят процессом; завершите его и повторите.',
        })
      case E.LOGIN_TIMEOUT:
      case E.LOGIN_CANCELLED:
        return new McpOAuthError(classified.code, classified.message, { ...options, hint: loginHint })
      case E.SERVER_UNREACHABLE:
        return new McpOAuthError(classified.code, classified.message, {
          ...options,
          hint: 'Проверьте сеть/VPN и адрес сервера.',
        })
      default:
        return classified
    }
  }

  /**
   * Wrap a classified failure so its thrown `message` carries the actionable
   * next step: the model and the chat surface read `message`, not `hint`.
   * @param {unknown} error - caught value.
   * @returns {McpOAuthError} a self-contained tool error.
   */
  function asToolError(error) {
    const classified = isMcpOAuthError(error) && error.hint !== undefined ? error : explain(error)
    return new McpOAuthError(classified.code, classified.userMessage, {
      ...(classified.status === undefined ? {} : { status: classified.status }),
      ...(classified.oauthError === undefined ? {} : { oauthError: classified.oauthError }),
    })
  }

  /**
   * Read the grant from the Keychain once and cache it in memory.
   * @returns {Promise<Record<string, any> | undefined>} the grant.
   */
  async function loadTokens() {
    if (tokens !== undefined) return tokens
    const stored = await store.read()
    if (stored === undefined) return undefined
    if (typeof stored.accessToken !== 'string' || stored.accessToken.length === 0) {
      throw new McpOAuthError(E.REAUTH_REQUIRED, `${label}: сохранённый вход повреждён (нет access-токена)`)
    }
    if (stored.resource !== config.url || stored.clientId !== config.clientId ||
        typeof stored.issuer !== 'string' || (config.authServer && stored.issuer !== config.authServer)) {
      throw new McpOAuthError(E.REAUTH_REQUIRED, `${label}: сохранённый вход не привязан к этой конфигурации`)
    }
    tokens = stored
    if (typeof stored.issuer === 'string') issuer = stored.issuer
    return tokens
  }

  /**
   * Discover (once) the authorization server for this MCP endpoint.
   * @returns {Promise<{issuer: string, resource: string, authorizationEndpoint: string, tokenEndpoint: string}>}
   */
  async function getAuthorizationServer(signal = lifetime.signal) {
    if (authorizationServer !== undefined) return authorizationServer
    authorizationServer = await discoverAuthorizationServer({
      serverUrl: config.url,
      allowInsecureHttp: config.allowInsecureHttp,
      ...(config.resourceMetadataUrl === undefined ? {} : { resourceMetadataUrl: config.resourceMetadataUrl }),
      ...(config.authServer === undefined ? {} : { authorizationServer: config.authServer }),
      timeoutMs: Math.min(20_000, Math.max(5_000, config.startupTimeoutMs)),
      signal,
    })
    return authorizationServer
  }

  /**
   * Exchange the refresh token for a new access token. Single-flight.
   * @param {Record<string, any>} previous - the grant being refreshed.
   * @returns {Promise<Record<string, any>>} the new grant.
   */
  async function doRefresh(previous) {
    try {
      if (typeof previous.refreshToken !== 'string' || previous.refreshToken.length === 0) {
        throw new McpOAuthError(E.REAUTH_REQUIRED, `${label}: нет refresh-токена`)
      }
      const server = await getAuthorizationServer()
      if (server.issuer !== previous.issuer) throw new McpOAuthError(E.REAUTH_REQUIRED, 'OAuth issuer изменился')
      const json = await refreshAccessToken({
        resource: server.resource,
        tokenEndpoint: server.tokenEndpoint,
        clientId: config.clientId,
        refreshToken: previous.refreshToken,
        allowInsecureHttp: config.allowInsecureHttp,
        signal: lifetime.signal,
      })
      lifetime.signal.throwIfAborted()
      const next = normalizeTokenResponse(json, { previous, resource: server.resource, issuer: server.issuer, clientId: config.clientId })
      await store.write(next)
      tokens = next
      issuer = server.issuer
      setState('authorized')
      ctx.logger.info(`${label}: access-токен обновлён`)
      return next
    } catch (error) {
      const classified = explain(error)
      if ([E.REFRESH_EXPIRED, E.CLIENT_REVOKED, E.REAUTH_REQUIRED].includes(classified.code)) {
        setState('reauth_required', classified)
        ctx.logger.warn(`${label}: ${classified.userMessage}`)
      } else {
        setState('error', classified)
        ctx.logger.warn(`${label}: обновить токен не удалось: ${classified.userMessage}`)
      }
      throw classified
    }
  }

  /**
   * Ensure the access token is valid, refreshing it inside the skew window.
   * @param {{force?: boolean, rejected?: string}} [options] - force a refresh after a 401.
   * @returns {Promise<Record<string, any>>} the valid grant.
   */
  async function ensureFresh(options = {}) {
    if (state === 'reauth_required') throw lastError ?? new McpOAuthError(E.REAUTH_REQUIRED, loginHint)
    const current = await loadTokens()
    if (current === undefined) throw new McpOAuthError(E.REAUTH_REQUIRED, `${label}: вход в MCP-сервер не выполнен`)
    if (refreshPromise) return refreshPromise
    if (options.rejected !== undefined && current.accessToken !== options.rejected) return current
    const expiresAt = typeof current.expiresAt === 'number' ? current.expiresAt : null
    const fresh = expiresAt !== null && expiresAt - Date.now() > config.refreshSkewMs
    if (options.force !== true && (expiresAt === null || fresh)) return current
    refreshPromise = doRefresh(current).finally(() => { refreshPromise = undefined })
    return refreshPromise
  }

  /** @returns {Promise<string>} a currently valid access token. */
  const getAccessToken = async () => (await ensureFresh()).accessToken

  /** Remove the current MCP tool generation. */
  function disposeTools() {
    for (const dispose of toolDisposers) {
      try { dispose() } catch { /* a registry disposer must not break teardown */ }
    }
    toolDisposers = []
  }

  /**
   * Publish one tool generation; a failure leaves no partial registration.
   * @param {Array<Record<string, any>>} listed - MCP tool descriptors.
   */
  function registerTools(listed) {
    disposeTools()
    /** @type {Array<() => void>} */
    const disposers = []
    const names = new Set()
    try {
      for (const tool of listed) {
        const definition = createMcpToolDefinition({
          serverName: config.serverName,
          tool,
          call: (rawName, args, signal) => callToolWithRetry(rawName, args, signal),
        })
        if (names.has(definition.name)) throw new Error('duplicate public tool name')
        names.add(definition.name)
        disposers.push(ctx.tools.register(definition))
      }
    } catch {
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore rollback noise */ }
      }
      throw new McpOAuthError(
        E.TOOL_REGISTRATION_FAILED,
        `${label}: не удалось зарегистрировать MCP-инструменты`,
      )
    }
    toolDisposers = disposers
  }

  /**
   * Connect the MCP client and publish its tools. Single-flight.
   * @returns {Promise<number>} the number of registered tools.
   */
  function connectAndRegister(signal = lifetime.signal) {
    connectPromise ??= (async () => {
      const next = new McpHttpClient({
        url: config.url,
        getAccessToken,
        onUnauthorized: (rejected) => ensureFresh({ force: true, rejected }),
        signal: lifetime.signal,
        timeoutMs: config.toolCallTimeoutMs,
      })
      await next.connect(signal)
      const listed = await next.listTools(signal)
      signal.throwIfAborted()
      client?.close()
      client = next
      try {
        registerTools(listed)
      } catch (error) {
        client = undefined
        next.close()
        throw error
      }
      setState('authorized')
      ctx.logger.info(`${label}: MCP подключён, инструментов: ${toolDisposers.length}`)
      return toolDisposers.length
    })().finally(() => { connectPromise = undefined })
    return connectPromise
  }

  /**
   * Call one MCP tool; a 401 triggers one forced refresh and one retry.
   * @param {string} rawName - the server's tool name.
   * @param {Record<string, unknown>} args - arguments.
   * @param {AbortSignal} [signal] - tool cancellation.
   * @returns {Promise<Record<string, any>>} raw MCP result.
   */
  async function callToolWithRetry(rawName, args, signal) {
    try {
      if (state === 'reauth_required') throw lastError
      if (logoutPromise || loginPromise) throw new McpOAuthError(E.MCP_ERROR, 'Идёт смена входа')
      if (client === undefined) await connectAndRegister()
      const active = client
      if (active === undefined) throw new McpOAuthError(E.REAUTH_REQUIRED, `${label}: MCP-клиент не подключён`)
      const previousRefresh = tokens?.refreshToken
      const result = await active.callTool(rawName, args, signal)
      const serialized = JSON.stringify(result)
      if ([previousRefresh, tokens?.refreshToken].some(value => value && serialized.includes(value))) {
        throw new McpOAuthError(E.MCP_ERROR, 'MCP response contains credentials')
      }
      return result
    } catch (error) {
      const classified = explain(error)
      if ([E.REAUTH_REQUIRED, E.REFRESH_EXPIRED, E.CLIENT_REVOKED, E.UNAUTHORIZED, E.TOOL_REGISTRATION_FAILED].includes(classified.code)) {
        setState('reauth_required', classified)
      } else if (classified.code === E.SERVER_UNREACHABLE) {
        setState('error', classified)
      }
      throw asToolError(classified)
    }
  }

  /**
   * Run one full sign-in attempt.
   * @param {AbortSignal} [signal] - tool cancellation.
   * @returns {Promise<string>} an owner-facing summary.
   */
  async function runLogin(signal) {
    await Promise.allSettled([started, refreshPromise, connectPromise])
    if (signal.aborted) throw new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')
    const priorState = state
    const priorError = lastError
    let grantReplaced = false
    setState('authenticating')
    ctx.logger.info(`${label}: начинаю OAuth-вход (discovery)`)
    try {
      const server = await getAuthorizationServer(signal)
      const pkce = createPkce()
      const expectedState = createState()
      const callback = await startLoopbackCallback({
        port: config.callbackPort,
        path: config.callbackPath,
        expectedState,
        timeoutMs: config.loginTimeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
      try {
        const authorizationUrl = buildAuthorizationUrl({
          authorizationEndpoint: server.authorizationEndpoint,
          clientId: config.clientId,
          redirectUri: callback.redirectUri,
          scopes: config.scopes,
          state: expectedState,
          codeChallenge: pkce.challenge,
          resource: server.resource,
        })
        ctx.logger.info(`${label}: открываю браузер для входа; пароль вводится только в браузере`)
        if (signal.aborted) throw new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')
        const launch = openBrowser(authorizationUrl, { command: config.browserCommand })
        const outcome = await Promise.race([callback.result, launch.then(() => callback.result)])
        if ('error' in outcome) {
          throw new McpOAuthError(
            E.LOGIN_CANCELLED,
            'вход отклонён',
          )
        }
        const json = await exchangeCode({
          tokenEndpoint: server.tokenEndpoint,
          clientId: config.clientId,
          code: outcome.code,
          resource: server.resource,
          codeVerifier: pkce.verifier,
          redirectUri: callback.redirectUri,
          allowInsecureHttp: config.allowInsecureHttp,
          signal,
        })
        const payload = normalizeTokenResponse(json, { resource: server.resource, issuer: server.issuer, clientId: config.clientId })
        if (signal.aborted) throw new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')
        client?.close()
        client = undefined
        await Promise.allSettled([refreshPromise, connectPromise])
        if (signal.aborted) throw new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')
        await store.write(payload)
        if (signal.aborted) throw new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')
        grantReplaced = true
        tokens = payload
        issuer = server.issuer
        setState('authenticating')
        const count = await connectAndRegister(signal)
        setState('authorized')
        ctx.logger.info(`${label}: вход выполнен, инструментов: ${count}`)
        return `Вход выполнен. OAuth issuer: ${server.issuer}. Зарегистрировано MCP-инструментов: ${count}.`
      } finally {
        callback.close()
      }
    } catch (error) {
      const classified = signal.aborted ? explain(new McpOAuthError(E.LOGIN_CANCELLED, 'вход отменён')) : explain(error)
      if (!grantReplaced && (priorState === 'authorized' || priorState === 'reauth_required')) {
        setState(priorState, priorState === 'reauth_required' ? priorError : classified)
      } else if ([E.LOGIN_CANCELLED, E.LOGIN_TIMEOUT].includes(classified.code)) setState('unauthenticated', classified)
      else if ([E.UNAUTHORIZED, E.REFRESH_EXPIRED, E.CLIENT_REVOKED, E.REAUTH_REQUIRED].includes(classified.code)) setState('reauth_required', classified)
      else setState('error', classified)
      ctx.logger.warn(`${label}: вход не выполнен: ${classified.userMessage}`)
      throw classified
    }
  }

  /**
   * Start or join the running sign-in attempt.
   * @param {AbortSignal} [signal] - tool cancellation.
   * @returns {Promise<string>} the attempt's summary.
   */
  function login(signal) {
    if (logoutPromise) throw new McpOAuthError(E.LOGIN_CANCELLED, 'Идёт выход')
    if (!loginPromise) {
      loginController = new AbortController()
      const signals = [loginController.signal, lifetime.signal]
      if (signal) signals.push(signal)
      loginPromise = runLogin(AbortSignal.any(signals)).finally(() => { loginPromise = undefined })
    }
    return loginPromise
  }

  /** @returns {Promise<string>} a secret-free status summary. */
  async function statusText() {
    let stored = tokens
    if (stored === undefined) {
      try {
        stored = await store.read()
      } catch (error) {
        return `${label}: Keychain недоступен: ${explain(error).userMessage}`
      }
    }
    const expiryDate = new Date(stored?.expiresAt ?? NaN)
    const expiry = Number.isFinite(expiryDate.getTime())
      ? expiryDate.toISOString()
      : 'неизвестен'
    const lines = [
      `MCP-сервер: ${config.serverName} (${displayUrl})`,
      `Состояние: ${state}`,
      `OAuth issuer: ${stored?.issuer ?? issuer ?? 'не определён'}`,
      `Access-токен действует до: ${expiry}`,
      `MCP-инструментов зарегистрировано: ${toolDisposers.length}`,
      `Инструмент входа: ${authToolName} (action: "login" | "status" | "logout")`,
    ]
    if (lastError !== undefined) lines.push(`Последняя ошибка: ${explain(lastError).userMessage}`)
    return lines.join('\n')
  }

  /**
   * Forget the stored grant and unregister the server's tools.
   * @returns {Promise<string>} an owner-facing summary.
   */
  function logout() {
    logoutPromise ??= forgetGrant().finally(() => { logoutPromise = undefined })
    return logoutPromise
  }

  async function forgetGrant() {
    loginController?.abort()
    await Promise.allSettled([started, loginPromise, refreshPromise, connectPromise])
    await store.remove()
    disposeTools()
    client?.close()
    client = undefined
    issuer = undefined
    authorizationServer = undefined
    tokens = undefined
    setState('unauthenticated')
    ctx.logger.info(`${label}: вход удалён из Keychain`)
    return `Вход удалён из Keychain, MCP-инструменты ${config.serverName} сняты. ${loginHint}`
  }

  /** Tool result carrying one text block. */
  const textResult = (text) => ({ content: [{ type: 'text', text }] })

  const authTool = {
    name: authToolName,
    description: `Управление OAuth-входом в MCP-сервер "${config.serverName}" (${displayUrl}). action="login" открывает браузер, сохраняет токены в macOS Keychain и регистрирует инструменты mcp__${config.serverName}__*; action="status" показывает состояние входа и срок токена; action="logout" удаляет сохранённый вход. Пароль вводится только в браузере.`,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['login', 'status', 'logout'],
          description: 'login — выполнить вход; status — показать состояние (по умолчанию); logout — удалить сохранённый вход.',
        },
      },
      additionalProperties: false,
    },
    timeoutMs: config.loginTimeoutMs + config.toolCallTimeoutMs,
    output: {
      schema: {
        type: 'object',
        properties: { content: { type: 'array', items: {} } },
        required: ['content'],
        additionalProperties: false,
      },
      render(_args, value) {
        const first = Array.isArray(value?.content) ? value.content[0] : undefined
        return [{ type: 'text', text: typeof first?.text === 'string' ? first.text : 'OK' }]
      },
    },
    async execute(args, execution) {
      const action = args !== null && typeof args === 'object' && typeof args.action === 'string' ? args.action : 'status'
      try {
        if (action === 'login') return textResult(await login(execution?.signal))
        if (action === 'logout') return textResult(await logout())
        if (action === 'status') return textResult(await statusText())
      } catch (error) {
        throw asToolError(explain(error))
      }
      throw new Error(`${label}: ожидается login, status или logout`)
    },
  }

  ctx.effect(() => ctx.tools.register(authTool), 'mcp-oauth.auth-tool')
  ctx.effect(() => () => {
    lifetime.abort(new Error('mcp-oauth disposed'))
    disposeTools()
    client?.close()
    client = undefined
  }, 'mcp-oauth.cleanup')

  /**
   * Restore a stored sign-in at activation and publish tools.
   * Failures never block Host startup: the auth tool stays available.
   */
  async function bootstrap() {
    try {
      const stored = await loadTokens()
      if (stored === undefined) {
        setState('unauthenticated')
        ctx.logger.info(`${label}: вход не выполнен; MCP-инструменты не зарегистрированы. ${loginHint}`)
        return
      }
      await connectAndRegister()
    } catch (error) {
      const classified = explain(error)
      const requiresLogin = [E.REAUTH_REQUIRED, E.REFRESH_EXPIRED, E.CLIENT_REVOKED, E.UNAUTHORIZED].includes(classified.code)
      setState(requiresLogin ? 'reauth_required' : 'error', classified)
      ctx.logger.warn(`${label}: старт без MCP-инструментов: ${classified.userMessage}`)
    }
  }

  const started = bootstrap()
  let timer
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, config.startupTimeoutMs)
    timer.unref?.()
  })
  try { await Promise.race([started, deadline]) } finally { clearTimeout(timer) }
}
