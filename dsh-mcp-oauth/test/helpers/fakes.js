/**
 * Local fake OAuth authorization server and fake MCP endpoint for tests.
 * Everything is plain HTTP on 127.0.0.1 with ephemeral ports.
 *
 * @module dsh-mcp-oauth/test/helpers/fakes
 */

import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'

/**
 * Listen on an ephemeral loopback port.
 * @param {import('node:http').Server} server - server to start.
 * @returns {Promise<number>} the port.
 */
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(/** @type {import('node:net').AddressInfo} */ (server.address()).port))
  })
}

/**
 * Read a request body.
 * @param {import('node:http').IncomingMessage} request - HTTP request.
 * @returns {Promise<string>} UTF-8 body.
 */
async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Send a JSON response.
 * @param {import('node:http').ServerResponse} response - response.
 * @param {number} status - HTTP status.
 * @param {unknown} body - JSON body.
 * @param {Record<string, string>} [headers] - extra headers.
 */
function sendJson(response, status, body, headers = {}) {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  response.end(text)
}

/**
 * Start the fake authorization server. It hosts the RFC 9728 protected-resource
 * metadata, the RFC 8414 metadata, the authorization endpoint (auto-approving)
 * and the token endpoint (code exchange and refresh with switchable failures).
 * @Returns {Promise<Record<string, any>>} the server handle.
 */
export async function startFakeAs() {
  /** @type {Record<string, any>} */
  const state = {
    mcpUrl: 'http://127.0.0.1:9/mcp',
    issuerBase: '',
    codes: new Map(),
    validTokens: new Set(),
    validRefreshTokens: new Set(),
    refreshMode: 'ok',
    refreshCount: 0,
    tokenRequests: [],
    pkceVerified: false,
    pkceMismatch: false,
    lastAuthorize: undefined,
    codeSeq: 0,
    tokenSeq: 0,
  }

  /**
   * Issue one access/refresh pair and remember it as valid.
   * @returns {{access: string, refresh: string}} the pair.
   */
  function issue() {
    state.tokenSeq += 1
    const access = `at-${state.tokenSeq}`
    const refresh = `rt-${state.tokenSeq}`
    state.validTokens.add(access)
    state.validRefreshTokens.add(refresh)
    return { access, refresh }
  }

  const server = createServer(async (request, response) => {
    const base = state.issuerBase
    const url = new URL(request.url ?? '/', base === '' ? 'http://127.0.0.1' : base)

    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      sendJson(response, 200, {
        resource: state.mcpUrl,
        authorization_servers: [base],
        scopes_supported: ['openid'],
        bearer_methods_supported: ['header'],
      })
      return
    }

    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      sendJson(response, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        grant_types_supported: ['authorization_code', 'refresh_token'],
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: ['openid', 'offline_access'],
      })
      return
    }

    if (request.method === 'GET' && url.pathname === '/authorize') {
      const clientId = url.searchParams.get('client_id')
      const redirectUri = url.searchParams.get('redirect_uri')
      const stateParam = url.searchParams.get('state')
      const challenge = url.searchParams.get('code_challenge')
      const method = url.searchParams.get('code_challenge_method')
      state.lastAuthorize = {
        clientId,
        redirectUri,
        state: stateParam,
        challenge,
        method,
        scope: url.searchParams.get('scope'),
        resource: url.searchParams.get('resource'),
      }
      if (clientId !== 'test-client' || redirectUri === null || stateParam === null || challenge === null || method !== 'S256') {
        sendJson(response, 400, { error: 'invalid_request' })
        return
      }
      state.codeSeq += 1
      const code = `code-${state.codeSeq}`
      state.codes.set(code, { challenge, redirectUri, state: stateParam })
      const location = new URL(redirectUri)
      location.searchParams.set('code', code)
      location.searchParams.set('state', stateParam)
      response.writeHead(302, { location: location.toString() })
      response.end()
      return
    }

    if (request.method === 'POST' && url.pathname === '/token') {
      const form = new URLSearchParams(await readBody(request))
      state.tokenRequests.push(Object.fromEntries(form))
      if (form.get('resource') !== state.mcpUrl) {
        sendJson(response, 400, { error: 'invalid_target' })
        return
      }
      const grantType = form.get('grant_type')
      if (grantType === 'authorization_code') {
        const code = form.get('code')
        const entry = code === null ? undefined : state.codes.get(code)
        if (entry === undefined || form.get('client_id') !== 'test-client' || form.get('redirect_uri') !== entry.redirectUri) {
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'unknown code' })
          return
        }
        state.codes.delete(code)
        const verifier = form.get('code_verifier') ?? ''
        const computed = createHash('sha256').update(verifier).digest('base64url')
        if (computed !== entry.challenge) {
          state.pkceMismatch = true
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' })
          return
        }
        state.pkceVerified = true
        const pair = issue()
        sendJson(response, 200, {
          access_token: pair.access,
          refresh_token: pair.refresh,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'openid offline_access',
        })
        return
      }
      if (grantType === 'refresh_token') {
        state.refreshCount += 1
        const refresh = form.get('refresh_token') ?? ''
        if (state.refreshMode === 'invalid_grant') {
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'refresh revoked' })
          return
        }
        if (state.refreshMode === 'invalid_client') {
          sendJson(response, 401, { error: 'invalid_client', error_description: 'client disabled' })
          return
        }
        if (state.refreshMode === 'http500') {
          sendJson(response, 500, { error: 'server_error' })
          return
        }
        if (!state.validRefreshTokens.has(refresh)) {
          sendJson(response, 400, { error: 'invalid_grant', error_description: 'unknown refresh token' })
          return
        }
        state.validRefreshTokens.delete(refresh)
        const pair = issue()
        sendJson(response, 200, {
          access_token: pair.access,
          refresh_token: pair.refresh,
          token_type: 'Bearer',
          expires_in: 3600,
        })
        return
      }
      sendJson(response, 400, { error: 'unsupported_grant_type' })
      return
    }

    sendJson(response, 404, { error: 'not_found', path: url.pathname })
  })

  const port = await listen(server)
  state.issuerBase = `http://127.0.0.1:${port}`
  return {
    base: state.issuerBase,
    state,
    issue,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  }
}

/**
 * Start the fake MCP server. It validates bearer tokens against the fake AS's
 * issued set, supports protocol negotiation, paginated `tools/list`, JSON and
 * SSE replies, and one-shot 401 injection.
 * @param {{asBase: string, isTokenValid: (token: string) => boolean, sse?: boolean}} options
 * @returns {Promise<Record<string, any>>} the server handle.
 */
export async function startFakeMcp(options) {
  /** @type {Record<string, any>} */
  const state = {
    calls: [],
    forceUnauthorizedOnce: false,
    sse: options.sse === true,
    sessionCounter: 0,
    initializedSessions: new Set(),
  }

  /** @type {Array<Record<string, any>>} */
  const tools = [
    {
      name: 'search_records',
      description: 'Ищет записи по строке запроса.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'строка поиска' } },
        required: ['query'],
      },
    },
    {
      name: 'get_record_overview',
      description: 'Возвращает карточку записи.',
      inputSchema: {
        type: 'object',
        properties: { record: { type: 'string' } },
        required: ['record'],
      },
    },
  ]

  /**
   * Write one JSON-RPC response as JSON or an SSE event.
   * @param {import('node:http').ServerResponse} response - response.
   * @param {Record<string, any>} payload - JSON-RPC response.
   */
  function sendRpc(response, payload) {
    if (!state.sse) {
      sendJson(response, 200, payload)
      return
    }
    const text = `event: message\ndata: ${JSON.stringify(payload)}\n\n`
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'mcp-session-id': 'sess-sse',
    })
    response.end(text)
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method !== 'POST' || url.pathname !== '/mcp') {
      sendJson(response, 404, { error: 'not_found' })
      return
    }
    const auth = request.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : ''
    if (state.forceUnauthorizedOnce || !options.isTokenValid(token)) {
      state.forceUnauthorizedOnce = false
      response.writeHead(401, {
        'content-type': 'application/json',
        'www-authenticate': `Bearer error="invalid_token", resource_metadata="${options.asBase}/.well-known/oauth-protected-resource/mcp"`,
      })
      response.end(JSON.stringify({ error: 'invalid_token' }))
      return
    }
    let message
    try {
      message = JSON.parse(await readBody(request))
    } catch {
      sendJson(response, 400, { error: 'parse_error' })
      return
    }
    const method = typeof message.method === 'string' ? message.method : ''
    if (method !== 'initialize' && (!state.initializedSessions.has(request.headers['mcp-session-id']) ||
        request.headers['mcp-protocol-version'] !== '2025-06-18')) {
      sendJson(response, 400, { error: 'invalid_session' })
      return
    }
    if (message.id === undefined) {
      // Notification: acknowledge without a body.
      response.writeHead(202)
      response.end()
      return
    }
    const id = message.id
    if (method === 'initialize') {
      state.sessionCounter += 1
      const sessionId = `sess-${state.sessionCounter}`
      state.initializedSessions.add(sessionId)
      sendJson(response, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-mcp', version: '0.0.1' },
        },
      }, { 'mcp-session-id': sessionId })
      return
    }
    if (method === 'tools/list') {
      const cursor = message.params?.cursor
      if (cursor === undefined) {
        sendRpc(response, { jsonrpc: '2.0', id, result: { tools: [tools[0]], nextCursor: 'page-2' } })
      } else {
        sendRpc(response, { jsonrpc: '2.0', id, result: { tools: [tools[1]] } })
      }
      return
    }
    if (method === 'tools/call') {
      const name = message.params?.name
      const args = message.params?.arguments ?? {}
      state.calls.push({ name, args, token })
      const tool = tools.find((candidate) => candidate.name === name)
      if (tool === undefined) {
        sendRpc(response, { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${String(name)}` } })
        return
      }
      sendRpc(response, {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `инструмент ${name} ответил на ${JSON.stringify(args)}` }],
        },
      })
      return
    }
    sendRpc(response, { jsonrpc: '2.0', id, error: { code: -32601, message: `method ${method} not found` } })
  })

  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    base: `http://127.0.0.1:${port}`,
    state,
    tools,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
    randomId: randomUUID,
  }
}
