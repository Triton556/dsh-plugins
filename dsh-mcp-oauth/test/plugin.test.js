/**
 * End-to-end tests for the plugin against local fake OAuth/MCP servers, with a
 * temporary macOS keychain and a controllable browser launcher.
 *
 * @module dsh-mcp-oauth/test/plugin
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { startFakeAs, startFakeMcp } from './helpers/fakes.js'
import {
  completeLogin,
  freePort,
  makeBrowserScript,
  makeTempKeychain,
  seedGrant,
  startPlugin,
  callAuth,
  textOf,
  waitForFile,
} from './helpers/harness.js'
import { KeychainStore } from '../src/keychain.js'
import { publicToolName } from '../src/tools.js'
import { resolveConfig } from '../index.js'
import { startLoopbackCallback } from '../src/oauth.js'

/**
 * Keychain-backed suites need the macOS `security` CLI; on other platforms the
 * cases are reported as skipped instead of failing.
 */
const keychainTest = process.platform === 'darwin'
  ? test
  : (name) => test(name, { skip: 'requires the macOS Keychain' }, () => {})

const SERVICE = 'dsh-mcp-oauth-test'
const SERVER_NAME = 'sample'
const CLIENT_ID = 'test-client'

/**
 * Build one isolated environment: fake AS, fake MCP, temp keychain, browser
 * recorder and a plugin config.
 * @param {{sse?: boolean, withMcp?: boolean}} [options] - variations.
 * @returns {Promise<Record<string, any>>}
 */
async function setup(options = {}) {
  const keychain = makeTempKeychain()
  const as = await startFakeAs()
  /** @type {Record<string, any> | undefined} */
  let mcp
  if (options.withMcp !== false) {
    mcp = await startFakeMcp({
      asBase: as.base,
      sse: options.sse === true,
      isTokenValid: (token) => as.state.validTokens.has(token),
    })
    as.state.mcpUrl = mcp.url
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mcp-oauth-browser-'))
  const urlFile = join(dir, 'url.txt')
  const previousUrlFile = process.env.BROWSER_URL_FILE
  process.env.BROWSER_URL_FILE = urlFile
  const browserCommand = makeBrowserScript(dir)
  const callbackPort = await freePort()
  const config = {
    serverName: SERVER_NAME,
    url: mcp?.url ?? 'http://127.0.0.1:9/mcp',
    clientId: CLIENT_ID,
    scopes: ['openid', 'offline_access'],
    callbackPort,
    keychain: { service: SERVICE, account: SERVER_NAME, path: keychain.path },
    allowInsecureHttp: true,
    refreshSkewMs: 60_000,
    loginTimeoutMs: 8_000,
    startupTimeoutMs: 5_000,
    browserCommand,
  }
  const plugin = await startPlugin(config)
  return {
    keychain,
    as,
    mcp,
    config,
    plugin,
    tools: plugin.tools,
    logs: plugin.logs,
    urlFile,
    callbackPort,
    store: new KeychainStore({ service: SERVICE, account: SERVER_NAME, keychainPath: keychain.path }),
    async close() {
      plugin.disposeAll()
      if (previousUrlFile === undefined) delete process.env.BROWSER_URL_FILE
      else process.env.BROWSER_URL_FILE = previousUrlFile
      await as.close()
      await mcp?.close()
      keychain.cleanup()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

keychainTest('login: discovery, PKCE exchange, keychain, tool call', async () => {
  const env = await setup()
  try {
    const login = await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    assert.match(login.text, /Вход выполнен/u)
    assert.equal(login.callbackStatus, 200)

    assert.equal(env.as.state.pkceVerified, true)
    assert.equal(env.as.state.pkceMismatch, false)
    assert.equal(env.as.state.lastAuthorize.method, 'S256')
    assert.equal(env.as.state.lastAuthorize.resource, env.mcp.url, 'RFC 8707 resource is sent')
    assert.match(env.as.state.lastAuthorize.scope, /offline_access/u)

    assert.ok(env.tools.has('mcp__sample__search_records'))
    assert.ok(env.tools.has('mcp__sample__get_record_overview'))
    assert.ok(env.tools.has('sample_mcp_auth'))

    const grant = await env.store.read()
    assert.equal(grant.accessToken, 'at-1')
    assert.equal(grant.refreshToken, 'rt-1')
    assert.equal(grant.issuer, env.as.base)

    const value = await env.tools.get('mcp__sample__search_records')
      .execute({ query: 'REC-10001' }, { signal: new AbortController().signal })
    assert.match(textOf(value), /REC-10001/u)
    assert.equal(env.mcp.state.calls.at(-1).token, 'at-1')

    const visible = env.logs.join('\n') + JSON.stringify(value)
    assert.ok(!visible.includes('at-1'), 'access token must not appear in logs or results')
    assert.ok(!visible.includes('rt-1'), 'refresh token must not appear in logs or results')
    assert.ok(!/access_token|refresh_token|code_verifier/u.test(visible))
  } finally {
    await env.close()
  }
})

keychainTest('refresh happens before expiry at startup', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    env.plugin.disposeAll()
    // Seed a grant that expires inside the refresh window, then remount.
    await seedGrant(
      { service: SERVICE, account: SERVER_NAME, path: env.keychain.path },
      {
        v: 1,
        issuer: env.as.base,
        resource: env.mcp.url,
        clientId: CLIENT_ID,
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        expiresAt: Date.now() + 2_000,
        tokenType: 'Bearer',
      },
    )
    const restarted = await startPlugin(env.config)
    try {
      assert.equal(env.as.state.refreshCount, 1, 'refresh must run before the first call')
      assert.ok(restarted.tools.has('mcp__sample__search_records'))
      const grant = await env.store.read()
      assert.equal(grant.accessToken, 'at-2')
      const value = await restarted.tools.get('mcp__sample__search_records')
        .execute({ query: 'REC-10001' }, { signal: new AbortController().signal })
      assert.match(textOf(value), /REC-10001/u)
      assert.equal(env.mcp.state.calls.at(-1).token, 'at-2')
    } finally {
      restarted.disposeAll()
    }
  } finally {
    await env.close()
  }
})

keychainTest('a 401 triggers one refresh and one retry', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    env.mcp.state.forceUnauthorizedOnce = true
    const value = await env.tools.get('mcp__sample__search_records')
      .execute({ query: 'REC-10001' }, { signal: new AbortController().signal })
    assert.match(textOf(value), /REC-10001/u)
    assert.equal(env.as.state.refreshCount, 1)
    assert.equal(env.mcp.state.calls.length, 1, 'only the retried call reached the tool')
    assert.equal(env.mcp.state.calls[0].token, 'at-2')
  } finally {
    await env.close()
  }
})

keychainTest('rejected refresh reports refresh_expired and keeps tools actionable', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    env.as.state.refreshMode = 'invalid_grant'
    env.mcp.state.forceUnauthorizedOnce = true
    await assert.rejects(
      env.tools.get('mcp__sample__search_records')
        .execute({ query: 'REC-10001' }, { signal: new AbortController().signal }),
      (error) => {
        assert.equal(error.code, 'refresh_expired')
        assert.match(error.message, /повторный вход/u)
        return true
      },
    )
    assert.ok(env.tools.has('mcp__sample__search_records'), 'tools stay registered')
    const status = textOf(await callAuth(env.tools, SERVER_NAME, 'status'))
    assert.match(status, /reauth_required/u)
    assert.match(status, /повторный вход/u)
    const attempts = env.as.state.refreshCount
    await assert.rejects(env.tools.get('mcp__sample__search_records').execute({}), { code: 'refresh_expired' })
    assert.equal(env.as.state.refreshCount, attempts)
    // The stored refresh token is not destroyed silently.
    const grant = await env.store.read()
    assert.equal(grant.refreshToken, 'rt-1')
  } finally {
    await env.close()
  }
})

keychainTest('rejected client reports client_revoked', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    env.as.state.refreshMode = 'invalid_client'
    env.mcp.state.forceUnauthorizedOnce = true
    await assert.rejects(
      env.tools.get('mcp__sample__search_records')
        .execute({ query: 'REC-10001' }, { signal: new AbortController().signal }),
      (error) => {
        assert.equal(error.code, 'client_revoked')
        return true
      },
    )
  } finally {
    await env.close()
  }
})

keychainTest('startup with a rejected refresh reports reauth_required', async () => {
  const env = await setup()
  try {
    await seedGrant(
      { service: SERVICE, account: SERVER_NAME, path: env.keychain.path },
      {
        v: 1,
        issuer: env.as.base,
        resource: env.mcp.url,
        clientId: CLIENT_ID,
        accessToken: 'at-1',
        refreshToken: 'rt-revoked',
        expiresAt: Date.now() - 1_000,
        tokenType: 'Bearer',
      },
    )
    const restarted = await startPlugin(env.config)
    try {
      assert.equal(restarted.tools.size, 1, 'only the auth tool remains')
      const status = textOf(await callAuth(restarted.tools, SERVER_NAME, 'status'))
      assert.match(status, /Состояние: reauth_required/u)
      assert.match(status, /нужен повторный вход/u)
    } finally {
      restarted.disposeAll()
    }
  } finally {
    await env.close()
  }
})

keychainTest('unreachable MCP server is reported without touching the keychain', async () => {
  const env = await setup({ withMcp: false })
  try {
    assert.ok(env.tools.has('sample_mcp_auth'))
    assert.equal(env.tools.size, 1, 'no MCP tools without a sign-in')
    await assert.rejects(
      callAuth(env.tools, SERVER_NAME, 'login'),
      (error) => {
        assert.equal(error.code, 'server_unreachable')
        assert.match(error.message, /не удалось связаться/u)
        return true
      },
    )
    assert.equal(await env.store.read(), undefined)
  } finally {
    await env.close()
  }
})

keychainTest('busy callback port is reported as port_busy', async () => {
  const env = await setup()
  try {
    const blocker = createServer()
    await new Promise((resolve) => blocker.listen(env.callbackPort, '127.0.0.1', () => resolve(undefined)))
    try {
      await assert.rejects(
        callAuth(env.tools, SERVER_NAME, 'login'),
        (error) => {
          assert.equal(error.code, 'port_busy')
          return true
        },
      )
    } finally {
      await new Promise((resolve) => blocker.close(() => resolve(undefined)))
    }
  } finally {
    await env.close()
  }
})

keychainTest('discovery failure is reported without a browser round trip', async () => {
  const env = await setup()
  try {
    env.config.resourceMetadataUrl = `${env.as.base}/missing-metadata`
    const plugin = await startPlugin(env.config)
    try {
      await assert.rejects(
        callAuth(plugin.tools, SERVER_NAME, 'login'),
        (error) => {
          assert.equal(error.code, 'discovery_failed')
          return true
        },
      )
    } finally {
      plugin.disposeAll()
    }
  } finally {
    await env.close()
  }
})

keychainTest('SSE replies are parsed', async () => {
  const env = await setup({ sse: true })
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    assert.ok(env.tools.has('mcp__sample__search_records'))
    const value = await env.tools.get('mcp__sample__search_records')
      .execute({ query: 'REC-10001' }, { signal: new AbortController().signal })
    assert.match(textOf(value), /REC-10001/u)
  } finally {
    await env.close()
  }
})

keychainTest('logout forgets the grant and removes the MCP tools', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    const text = textOf(await callAuth(env.tools, SERVER_NAME, 'logout'))
    assert.match(text, /Вход удалён/u)
    assert.equal(env.tools.has('mcp__sample__search_records'), false)
    assert.ok(env.tools.has('sample_mcp_auth'))
    assert.equal(await env.store.read(), undefined)
    const status = textOf(await callAuth(env.tools, SERVER_NAME, 'status'))
    assert.match(status, /unauthenticated/u)
  } finally {
    await env.close()
  }
})

keychainTest('status before login lists no secrets and points at the login action', async () => {
  const env = await setup()
  try {
    const status = textOf(await callAuth(env.tools, SERVER_NAME, 'status'))
    assert.match(status, /unauthenticated|reauth_required/u)
    assert.match(status, /sample_mcp_auth/u)
    assert.ok(!/at-\d|rt-\d/u.test(status))
  } finally {
    await env.close()
  }
})

test('loopback callback rejects a wrong state and still accepts the right one', async () => {
  const port = await freePort()
  const callback = await startLoopbackCallback({ port, expectedState: 'expected' })
  try {
    const wrong = await fetch(`http://127.0.0.1:${port}/callback?code=x&state=wrong`)
    assert.equal(wrong.status, 400)
    const right = await fetch(`http://127.0.0.1:${port}/callback?code=good&state=expected`)
    assert.equal(right.status, 200)
    assert.deepEqual(await callback.result, { code: 'good' })
  } finally {
    callback.close()
  }
})

test('public tool names follow the mcp-client contract', () => {
  assert.equal(publicToolName('example', 'search_records'), 'mcp__example__search_records')
  assert.equal(publicToolName('example2', 'search_rows'), 'mcp__example2__search_rows')
  const long = publicToolName('example', 'x'.repeat(80))
  assert.equal(long.length, 64)
  assert.match(long, /^mcp__example__x+_[0-9a-f]{12}$/u)
  const invalid = publicToolName('example', 'search/records?')
  assert.match(invalid, /_[0-9a-f]{12}$/u)
  assert.match(invalid, /^[A-Za-z0-9_-]+$/u)
})

test('config validation rejects unsafe values', () => {
  assert.throws(() => resolveConfig({ url: 'https://x/mcp', clientId: 'c' }), /serverName/u)
  assert.throws(() => resolveConfig({ serverName: 'bad name', url: 'https://x/mcp', clientId: 'c' }), /serverName/u)
  assert.throws(() => resolveConfig({ serverName: 'sample', url: 'http://x/mcp', clientId: 'c' }), /https/u)
  assert.throws(() => resolveConfig({ serverName: 'sample', url: 'https://x/mcp' }), /clientId/u)
  const config = resolveConfig({
    serverName: 'sample',
    url: 'https://x/mcp',
    clientId: 'sample-public-client',
    keychain: { service: 'svc', account: 'acct' },
  })
  assert.equal(config.callbackPort, 8766)
  assert.deepEqual(config.scopes, ['openid', 'offline_access'])
  assert.equal(config.keychain.service, 'svc')
})

keychainTest('parallel logins share the browser flow and concurrent 401s share rotation', async () => {
  const env = await setup()
  try {
    const options = { tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile }
    const [first, second] = await Promise.all([completeLogin(options), callAuth(env.tools, SERVER_NAME, 'login')])
    assert.equal(first.text, textOf(second))
    assert.equal(env.as.state.codeSeq, 1)
    env.as.state.validTokens.clear()
    const tool = env.tools.get('mcp__sample__search_records')
    await Promise.all(Array.from({ length: 6 }, () => tool.execute({ query: 'fixture' })))
    assert.equal(env.as.state.refreshCount, 1)
    assert.equal(env.mcp.state.calls.length, 6)
  } finally { await env.close() }
})

keychainTest('initialize recovers a rejected bearer once while restoring the grant', async () => {
  const env = await setup()
  try {
    await completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile })
    env.plugin.disposeAll()
    env.as.state.validTokens.clear()
    const plugin = await startPlugin(env.config)
    try {
      assert.equal(env.as.state.refreshCount, 1)
      assert.ok(plugin.tools.has('mcp__sample__search_records'))
    } finally { plugin.disposeAll() }
  } finally { await env.close() }
})

keychainTest('logout cancels a login waiting for the browser and leaves no grant', async () => {
  const env = await setup()
  try {
    const cancelled = assert.rejects(callAuth(env.tools, SERVER_NAME, 'login'), { code: 'login_cancelled' })
    await waitForFile(env.urlFile)
    await callAuth(env.tools, SERVER_NAME, 'logout')
    await cancelled
    assert.equal(await env.store.read(), undefined)
    assert.match(textOf(await callAuth(env.tools, SERVER_NAME, 'status')), /unauthenticated/u)
    assert.equal(env.tools.size, 1)
  } finally { await env.close() }
})

keychainTest('legacy or misbound grants require login before any authenticated request', async () => {
  const env = await setup()
  try {
    for (const fields of [{}, { resource: env.as.base }, { resource: env.mcp.url, clientId: 'old-client' }]) {
      await env.store.write({ accessToken: 'fixture', issuer: env.as.base, clientId: CLIENT_ID, ...fields })
      const plugin = await startPlugin(env.config)
      try {
        assert.match(textOf(await callAuth(plugin.tools, SERVER_NAME, 'status')), /reauth_required/u)
        assert.equal(env.as.state.refreshCount, 0)
        assert.equal(env.mcp.state.sessionCounter, 0)
      } finally { plugin.disposeAll() }
    }
  } finally { await env.close() }
})

keychainTest('public name collisions roll back the complete registration', async () => {
  const env = await setup()
  try {
    env.mcp.tools[0].name = 'name/changed'
    env.mcp.tools[1].name = publicToolName(SERVER_NAME, env.mcp.tools[0].name).slice(`mcp__${SERVER_NAME}__`.length)
    await assert.rejects(completeLogin({ tools: env.tools, serverName: SERVER_NAME, urlFile: env.urlFile }),
      { code: 'tool_registration_failed' })
    assert.equal(env.tools.size, 1)
    assert.match(textOf(await callAuth(env.tools, SERVER_NAME, 'status')), /Состояние: error/u)
  } finally { await env.close() }
})
