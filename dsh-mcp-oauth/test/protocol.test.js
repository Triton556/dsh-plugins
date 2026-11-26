import { test } from 'node:test'
import assert from 'node:assert/strict'
import { discoverAuthorizationServer, requestToken, normalizeTokenResponse, startLoopbackCallback } from '../src/oauth.js'
import { McpHttpClient } from '../src/mcp.js'
import { KeychainStore } from '../src/keychain.js'

const resource = 'https://mcp.example.com/mcp'
const issuer = 'https://id.example.com'
const discovery = { serverUrl: resource, resourceMetadataUrl: resource + '/metadata' }
const metadata = { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
  code_challenge_methods_supported: ['S256'] }

test('discovery requires an exact issuer, matching resource and secure metadata', async () => {
  for (const [advertised, as] of [[resource, { ...metadata, issuer: undefined }],
    [resource, { ...metadata, issuer: issuer + '/' }], [issuer, metadata],
    [resource, { ...metadata, token_endpoint: 'http://id.example.com/token' }],
    [resource, { ...metadata, code_challenge_methods_supported: ['plain'] }]]) {
    await assert.rejects(discoverAuthorizationServer({ ...discovery, fetchImpl: async (url, init) => {
      assert.equal(init.redirect, 'error')
      return Response.json(url === discovery.resourceMetadataUrl
        ? { resource: advertised, authorization_servers: [issuer] } : as)
    } }), { code: 'discovery_failed' })
  }
  let requests = 0
  await assert.rejects(discoverAuthorizationServer({ serverUrl: resource, fetchImpl: async () => {
    requests++
    return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="http://id.example.com/meta"' } })
  } }), { code: 'discovery_failed' })
  assert.equal(requests, 1)
})

test('OIDC fallback with issuer path and token transport rejects response diagnostics', async () => {
  const nested = issuer + '/tenant'
  const server = await discoverAuthorizationServer({ ...discovery, fetchImpl: async (url) => {
    if (url === discovery.resourceMetadataUrl) return Response.json({ resource, authorization_servers: [nested] })
    if (url === nested + '/.well-known/openid-configuration') return Response.json({ ...metadata, issuer: nested })
    return new Response(null, { status: 404 })
  } })
  assert.equal(server.issuer, nested)
  const marker = 'upstream-diagnostic-marker'
  for (const [status, error, expected] of [[400, marker, 'token_error'], [500, marker, 'server_unreachable'], [503, 'invalid_grant', 'server_unreachable'],
    [400, 'invalid_grant', 'refresh_expired'], [401, 'unauthorized_client', 'client_revoked']]) {
    await assert.rejects(requestToken({ tokenEndpoint: metadata.token_endpoint, phase: 'refresh_token', form: {},
      fetchImpl: async (_, init) => {
        assert.equal(init.redirect, 'error')
        return Response.json({ error, error_description: marker }, { status })
      } }), err => err.code === expected && ![err.message, JSON.stringify(err)].join('').includes(marker))
  }
})

test('refresh without expiry discards the old expiry and retains an omitted refresh token', () => {
  const previous = { expiresAt: 100, refreshToken: 'fixture' }
  const context = { issuer, resource, clientId: 'sample', previous, now: 200 }
  const result = normalizeTokenResponse({ access_token: 'sample-access' }, context)
  assert.equal(result.expiresAt, null)
  assert.equal(result.refreshToken, previous.refreshToken)
  assert.equal(normalizeTokenResponse({ expires_in: 0 }, context).expiresAt, 200)
})

test('callback restricts its bind address and handles prior cancellation', async () => {
  await assert.rejects(startLoopbackCallback({ port: 0, host: 'example.com' }), /loopback/u)
  const callback = await startLoopbackCallback({ port: 0, expectedState: 'expected', signal: AbortSignal.abort() })
  await assert.rejects(callback.result, { code: 'login_cancelled' })
})

test('Keychain rejects command delimiters before spawning a process', () => {
  for (const keychainPath of ['/tmp/first\nsecond', '/tmp/a"b', '-v']) {
    assert.throws(() => new KeychainStore({ account: 'example', service: 'sample', keychainPath }), /safe absolute path/u)
  }
})

function client(fetchImpl, options = {}) {
  return new McpHttpClient({ url: resource, getAccessToken: async () => 'fixture-access', fetchImpl, ...options })
}

test('SSE returns the matching reply and cancels an open, chunked stream', async () => {
  let cancelled = false
  const bytes = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const part of ['data: {"id":2}\r\n\r', '\ndata: {"jsonrpc":"2.0",\r\n',
        'data: "id":1,"result":{"tools":[]}}\r', '\n\r']) controller.enqueue(bytes.encode(part))
    },
    cancel() { cancelled = true },
  })
  const mcp = client(async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
  assert.deepEqual(await mcp.listTools(), [])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cancelled, true)
})

test('401 retries once, 403 never refreshes, and only initialize sets the session', async () => {
  for (const status of [401, 403]) {
    let requests = 0
    let refreshes = 0
    const mcp = client(async (_, init) => {
      requests++
      assert.equal(init.redirect, 'error')
      return new Response(null, { status, headers: { 'mcp-session-id': 'unaccepted' } })
    }, { onUnauthorized: async () => { refreshes++; return { accessToken: 'new-fixture' } } })
    await assert.rejects(mcp.listTools(), { status })
    assert.equal(requests, status === 401 ? 2 : 1)
    assert.equal(refreshes, status === 401 ? 1 : 0)
    assert.equal(mcp.sessionId, undefined)
  }
})

test('JSON-RPC rejects mismatched ids, malformed results, reflected credentials and raw error messages', async () => {
  for (const reply of [{ id: 2, result: {} }, { id: 1, result: {} }, { id: 1, error: { code: -1, message: 'fixture-access' } },
    { id: 1, result: { tools: [], reflected: 'fixture-access' } }]) {
    await assert.rejects(client(async () => Response.json({ jsonrpc: '2.0', ...reply })).listTools(),
      err => ['mcp_error', 'server_error'].includes(err.code) && !err.message.includes('fixture-access'))
  }
})

test('timeout and caller cancellation also interrupt a pending shared token read', async () => {
  const getAccessToken = () => new Promise(() => {})
  const mcp = client(assert.fail, { getAccessToken, timeoutMs: 25 })
  const controller = new AbortController()
  const pending = mcp.listTools(controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: 'mcp_error' })
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(mcp.listTools(), { code: 'server_unreachable' }) }
  finally { clearTimeout(keepAlive) }
})
