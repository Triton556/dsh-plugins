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
   *   timeoutMs?: number, clientInfo?: {name: string, version: string}}} options
   */
  constructor(options) {
    this.url = options.url
    this.getAccessToken = options.getAccessToken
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
    this.closed = false
  }

  /** Run `initialize` and announce the client as initialized. */
  async connect() {
    const result = await this.#rpc('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.clientInfo,
    })
    if (result !== null && typeof result === 'object') {
      const negotiated = /** @type {{protocolVersion?: unknown, serverInfo?: unknown, capabilities?: unknown}} */ (result).protocolVersion
      if (typeof negotiated === 'string' && negotiated.length > 0) this.protocolVersion = negotiated
      const serverInfo = /** @type {{serverInfo?: unknown}} */ (result).serverInfo
      if (serverInfo !== null && typeof serverInfo === 'object' && !Array.isArray(serverInfo)) {
        this.serverInfo = /** @type {Record<string, unknown>} */ (serverInfo)
      }
      const capabilities = /** @type {{capabilities?: unknown}} */ (result).capabilities
      if (capabilities !== null && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
        this.capabilities = /** @type {Record<string, unknown>} */ (capabilities)
      }
    }
    await this.#notify('notifications/initialized', {})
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
      if (Array.isArray(listed)) {
        for (const tool of listed) {
          if (tool !== null && typeof tool === 'object' && typeof tool.name === 'string') {
            tools.push(tool)
          }
        }
      }
      const next = result !== null && typeof result === 'object'
        ? /** @type {{nextCursor?: unknown}} */ (result).nextCursor
        : undefined
      if (typeof next !== 'string' || next.length === 0) return tools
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
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      throw new McpOAuthError(E.MCP_ERROR, `MCP tool "${name}" returned a non-object result`)
    }
    return /** @type {Record<string, any>} */ (result)
  }

  /** Release local state. The transport is stateless HTTP, so nothing is aborted. */
  close() {
    this.closed = true
  }

  /**
   * One JSON-RPC request.
   * @param {string} method - JSON-RPC method.
   * @param {Record<string, unknown>} params - method params.
   * @param {AbortSignal} [signal] - combined with the client timeout.
   * @returns {Promise<any>} `result` from the reply.
   */
  async #rpc(method, params, signal) {
    if (this.closed) throw new McpOAuthError(E.MCP_ERROR, 'MCP client is closed')
    const token = await this.getAccessToken()
    const id = this.nextId++
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    }
    if (this.sessionId !== undefined) headers['mcp-session-id'] = this.sessionId
    if (method !== 'initialize') headers['mcp-protocol-version'] = this.protocolVersion

    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response
    try {
      response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: combined,
      })
    } catch (error) {
      if (signal?.aborted === true) throw new McpOAuthError(E.MCP_ERROR, `MCP ${method}: запрос отменён`, { cause: error })
      if (combined.aborted && !timeout.aborted) throw new McpOAuthError(E.MCP_ERROR, `MCP ${method}: запрос отменён`, { cause: error })
      if (timeout.aborted) throw new McpOAuthError(E.SERVER_UNREACHABLE, `MCP-сервер не ответил на ${method} за ${Math.round(this.timeoutMs / 1000)} с`, { cause: error })
      throw new McpOAuthError(
        E.SERVER_UNREACHABLE,
        `MCP-сервер ${this.url} недоступен: ${describeNetworkError(error)}`,
        { cause: error },
      )
    }

    const session = response.headers.get('mcp-session-id')
    if (typeof session === 'string' && session.length > 0) this.sessionId = session

    if (response.status === 401) {
      throw new McpOAuthError(E.UNAUTHORIZED, 'MCP-сервер отклонил токен (HTTP 401)', { status: 401 })
    }
    if (response.status === 403) {
      throw new McpOAuthError(E.UNAUTHORIZED, 'MCP-сервер отказал в доступе (HTTP 403): не хватает scope', { status: 403 })
    }
    if (response.status === 404) {
      throw new McpOAuthError(E.SERVER_ERROR, `MCP endpoint ${this.url} не найден (HTTP 404)`, { status: 404 })
    }
    if (!response.ok) {
      throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: HTTP ${response.status}`, { status: response.status })
    }

    const contentType = response.headers.get('content-type') ?? ''
    const message = contentType.includes('text/event-stream')
      ? await readSseReply(response, id, method)
      : await readJsonReply(response, id, method)

    if (message.error !== undefined && message.error !== null) {
      const error = /** @type {{message?: unknown, code?: unknown}} */ (message.error)
      const text = typeof error.message === 'string' ? error.message : 'JSON-RPC error'
      const code = typeof error.code === 'number' || typeof error.code === 'string' ? ` (${error.code})` : ''
      throw new McpOAuthError(E.MCP_ERROR, `MCP ${method}: ${text}${code}`)
    }
    return message.result
  }

  /**
   * POST a JSON-RPC notification. Failures are non-fatal by design.
   * @param {string} method - notification method.
   * @param {Record<string, unknown>} params - params.
   */
  async #notify(method, params) {
    const token = await this.getAccessToken()
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': this.protocolVersion,
    }
    if (this.sessionId !== undefined) headers['mcp-session-id'] = this.sessionId
    try {
      await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch {
      // The notification is advisory; a server that rejects it still serves tools.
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
  } catch (error) {
    throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: ответ не является JSON`, { cause: error })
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
  const text = await response.text()
  for (const block of text.split(/\r?\n\r?\n/u)) {
    /** @type {string[]} */
    const dataLines = []
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /u, ''))
    }
    if (dataLines.length === 0) continue
    let parsed
    try {
      parsed = JSON.parse(dataLines.join('\n'))
    } catch {
      continue
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (message !== null && typeof message === 'object' && message.id === id) return message
    }
  }
  throw new McpOAuthError(E.SERVER_ERROR, `MCP ${method}: в SSE-потоке нет ответа с id ${id}`)
}
