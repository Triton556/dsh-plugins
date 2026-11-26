/**
 * Minimal MCP client over the Streamable HTTP transport.
 *
 * Only what this plugin needs: `initialize`, `notifications/initialized`,
 * `tools/list` (cursor pagination) and `tools/call`. Responses may be plain
 * JSON or an SSE stream; both are accepted, and JSON-RPC ids correlate the
 * reply. The access token is obtained per request through `getAccessToken`, so
 * a refreshed token is used without rebuilding the client.
 *
 * @module dsh-mcp-oauth/mcp
 */

import { McpOAuthError, ERROR_CODES as E, describeNetworkError } from './errors.js'

/** Protocol revision sent in `initialize`; the server may negotiate another. */
export const MCP_PROTOCOL_VERSION = '2025-06-18'
const MAX_TOOL_PAGES = 50

/**
 * HTTP JSON-RPC client for one MCP endpoint.
 */
export class McpHttpClient {
  /**
   * @param {{url: string, getAccessToken: () => Promise<string>, fetchImpl?: typeof fetch,
   *   onUnauthorized?: (rejected: string) => Promise<{accessToken: string}>, signal?: AbortSignal,
   *   timeoutMs?: number, clientInfo?: {name: string, version: string}}} options
   */
  constructor(options) {
    this.url = options.url
    this.getAccessToken = options.getAccessToken
    this.onUnauthorized = options.onUnauthorized
    this.lifetime = new AbortController()
    this.signal = options.signal ? AbortSignal.any([options.signal, this.lifetime.signal]) : this.lifetime.signal
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
    this.clientInfo = options.clientInfo ?? { name: 'dsh-mcp-oauth', version: '0.1.0' }
    /** @type {string | undefined} */
    this.sessionId = undefined
    /** @type {string} */
    this.protocolVersion = MCP_PROTOCOL_VERSION
    /** @type {Record<string, unknown> | undefined} */
    this.serverInfo = undefined
    /** @type {Record<string, unknown> | undefined} */
    this.capabilities = undefined
    this.nextId = 1
  }

  /** Run `initialize` and announce the client as initialized. */
  async connect(signal) {
    const result = await this.#rpc('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.clientInfo,
    }, signal)
    if (result !== null && typeof result === 'object') {
      const negotiated = /** @type {{protocolVersion?: unknown, serverInfo?: unknown, capabilities?: unknown}} */ (result).protocolVersion
      if (![MCP_PROTOCOL_VERSION, '2025-03-26'].includes(negotiated)) {
        throw new McpOAuthError(E.SERVER_ERROR, 'MCP protocol version is unsupported')
      }
      this.protocolVersion = negotiated
      const serverInfo = /** @type {{serverInfo?: unknown}} */ (result).serverInfo
      if (serverInfo !== null && typeof serverInfo === 'object' && !Array.isArray(serverInfo)) {
        this.serverInfo = /** @type {Record<string, unknown>} */ (serverInfo)
      }
      const capabilities = /** @type {{capabilities?: unknown}} */ (result).capabilities
      if (capabilities !== null && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
        this.capabilities = /** @type {Record<string, unknown>} */ (capabilities)
      }
    } else {
      throw new McpOAuthError(E.SERVER_ERROR, 'invalid MCP initialize result')
    }
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, signal)
  }

  /**
   * List every tool, following `nextCursor`.
   * @param {AbortSignal} [signal] - cancellation.
   * @returns {Promise<Array<Record<string, any>>>} the tool descriptors.
   */
  async listTools(signal) {
    /** @type {Array<Record<string, any>>} */
    const tools = []
    /** @type {string | undefined} */
    let cursor
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = await this.#rpc('tools/list', cursor === undefined ? {} : { cursor }, signal)
      const listed = result !== null && typeof result === 'object'
        ? /** @type {{tools?: unknown, nextCursor?: unknown}} */ (result).tools
        : undefined
      if (!Array.isArray(listed)) throw new McpOAuthError(E.SERVER_ERROR, 'invalid tools/list result')
      for (const tool of listed) {
        if (tool !== null && typeof tool === 'object' && typeof tool.name === 'string') {
          tools.push(tool)
        }
      }
      const next = result !== null && typeof result === 'object'
        ? /** @type {{nextCursor?: unknown}} */ (result).nextCursor
        : undefined
      if (next === undefined || next === '') return tools
      if (typeof next !== 'string') throw new McpOAuthError(E.SERVER_ERROR, 'invalid tools/list cursor')
      cursor = next
    }
    throw new McpOAuthError(E.MCP_ERROR, `tools/list exceeded ${MAX_TOOL_PAGES} pages`)
  }

  /**
   * Invoke one tool.
   * @param {string} name - the server's raw tool name.
   * @param {Record<string, unknown>} args - tool arguments.
   * @param {AbortSignal} [signal] - cancellation.
   * @returns {Promise<Record<string, any>>} the raw `tools/call` result.
   */
  async callTool(name, args, signal) {
    const result = await this.#rpc('tools/call', { name, arguments: args }, signal)
    if (!Array.isArray(result?.content)) {
      throw new McpOAuthError(E.MCP_ERROR, 'invalid tools/call content')
    }
    return /** @type {Record<string, any>} */ (result)
  }

  /** Abort requests belonging to this client generation. */
  close() {
    this.lifetime.abort()
  }

  /**
   * One JSON-RPC request.
   * @param {string} method - JSON-RPC method.
   * @param {Record<string, unknown>} params - method params.
   * @param {AbortSignal} [signal] - combined with the client timeout.
   * @returns {Promise<any>} `result` from the reply.
   */
  async #rpc(method, params, signal) {
    return this.#post({ jsonrpc: '2.0', id: this.nextId++, method, params }, signal)
  }

  async #post(message, signal) {
    const { id, method } = message
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const signals = [this.signal, timeout]
    if (signal) signals.push(signal)
    const combined = AbortSignal.any(signals)
    // Refresh is shared. Cancelling one caller must let the other waiters finish.
    let rejectAborted
    const aborted = new Promise((_, reject) => { rejectAborted = reject })
    const onAbort = () => rejectAborted(combined.reason)
    combined.addEventListener('abort', onAbort, { once: true })
    try {
      combined.throwIfAborted()
      let token = await Promise.race([this.getAccessToken(), aborted])
      const firstToken = token
      for (let attempt = 0; ; attempt++) {
        combined.throwIfAborted()
        const headers = {
          'content-type': 'application/json', accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        }
        if (this.sessionId !== undefined) headers['mcp-session-id'] = this.sessionId
        if (method !== 'initialize') headers['mcp-protocol-version'] = this.protocolVersion
        const response = await this.fetchImpl(this.url, {
          method: 'POST', headers, body: JSON.stringify(message), signal: combined, redirect: 'error',
        })
        if (!response.ok) {
          await response.body?.cancel()
          if (response.status === 401 && attempt === 0 && this.onUnauthorized) {
            combined.throwIfAborted()
            const grant = await Promise.race([this.onUnauthorized(token), aborted])
            token = grant.accessToken
            continue
          }
          const code = response.status === 401 ? E.UNAUTHORIZED : E.SERVER_ERROR
          throw new McpOAuthError(code, `MCP ${method}: HTTP ${response.status}`, { status: response.status })
        }
        if (id === undefined) {
          await response.body?.cancel()
          return
        }
        if (method === 'initialize') this.sessionId = response.headers.get('mcp-session-id') ?? undefined
        const contentType = response.headers.get('content-type') ?? ''
        const reply = contentType.includes('text/event-stream')
          ? await readSseReply(response, id, method)
          : await readJsonReply(response, id, method)
        if (reply.jsonrpc !== '2.0' || (('error' in reply) === ('result' in reply))) {
          throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: invalid JSON-RPC response`)
        }
        if ('error' in reply) {
          const code = Number.isInteger(reply.error?.code) ? ` (${reply.error.code})` : ''
          throw new McpOAuthError(E.MCP_ERROR, `MCP ${method}: JSON-RPC error${code}`)
        }
        const serialized = JSON.stringify(reply.result)
        if (serialized.includes(token) || (firstToken !== token && serialized.includes(firstToken))) {
          throw new McpOAuthError(E.MCP_ERROR, 'MCP response contains credentials')
        }
        return reply.result
      }
    } catch (error) {
      if (timeout.aborted) throw new McpOAuthError(E.SERVER_UNREACHABLE, `MCP ${method}: timeout`)
      if (combined.aborted) throw new McpOAuthError(E.MCP_ERROR, `MCP ${method}: запрос отменён`)
      if (error instanceof McpOAuthError) throw error
      throw new McpOAuthError(E.SERVER_UNREACHABLE, `MCP ${method}: ${describeNetworkError(error)}`)
    } finally {
      combined.removeEventListener('abort', onAbort)
    }
  }
}

/**
 * Read a JSON (or batched JSON) reply and pick the matching response.
 * @param {Response} response - HTTP response.
 * @param {number} id - request id.
 * @param {string} method - method name for diagnostics.
 * @returns {Promise<Record<string, any>>} the JSON-RPC response object.
 */
async function readJsonReply(response, id, method) {
  const text = await response.text()
  let parsed
  try {
    parsed = text.length === 0 ? undefined : JSON.parse(text)
  } catch {
    throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: ответ не является JSON`)
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed]
  const hit = messages.find((message) => message !== null && typeof message === 'object' && message.id === id)
  if (hit === undefined) {
    throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: в ответе нет JSON-RPC сообщения с id ${id}`)
  }
  return hit
}

/**
 * Read an SSE reply and pick the matching JSON-RPC response.
 * @param {Response} response - HTTP response whose body is an event stream.
 * @param {number} id - request id.
 * @param {string} method - method name for diagnostics.
 * @returns {Promise<Record<string, any>>} the JSON-RPC response object.
 */
async function readSseReply(response, id, method) {
  let pending = ''
  let data = []
  let skipLF = false
  const stream = response.body?.pipeThrough(new TextDecoderStream())
  if (stream) {
    for await (const chunk of stream) {
      pending += chunk
      while (pending.length) {
        if (skipLF && pending.startsWith('\n')) pending = pending.slice(1)
        skipLF = false
        const end = pending.search(/[\r\n]/u)
        if (end < 0) break
        const line = pending.slice(0, end)
        skipLF = pending[end] === '\r'
        pending = pending.slice(end + 1)
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /u, ''))
        if (line !== '' || data.length === 0) continue
        const event = data.join('\n')
        data = []
        let parsed
        try { parsed = JSON.parse(event) } catch { continue }
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (message?.id === id) return message
        }
      }
    }
  }
  throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: в SSE-потоке нет ответа с id ${id}`)
}
