/**
 * Test harness: an in-memory DSH context, a temporary macOS keychain, a
 * controllable browser launcher and helpers to drive one login attempt.
 *
 * @module dsh-mcp-oauth/test/helpers/harness
 */

import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { apply } from '../../index.js'
import { KeychainStore } from '../../src/keychain.js'

/**
 * Ask the OS for a free loopback port.
 * @returns {Promise<number>} the port.
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port
      server.close(() => resolve(port))
    })
  })
}

/**
 * Create an isolated keychain for one test.
 * @returns {{path: string, cleanup: () => void}}
 */
export function makeTempKeychain() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mcp-oauth-'))
  const path = join(dir, 'temporary test.keychain-db')
  const password = randomBytes(24).toString('hex')
  try {
    if (!/^\/[a-zA-Z0-9._/ -]+$/u.test(path)) throw new Error('unsafe temporary keychain path')
    for (const operation of ['create-keychain', 'unlock-keychain']) {
      execFileSync('/usr/bin/security', ['-i'], {
        input: `${operation} -p ${password} "${path}"\n`, stdio: ['pipe', 'ignore', 'ignore'],
      })
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return {
    path,
    cleanup() {
      try {
        execFileSync('security', ['delete-keychain', path], { stdio: 'ignore' })
      } catch {
        // best effort
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/**
 * Build a recording DSH-like context.
 * @returns {{ctx: Record<string, any>, tools: Map<string, any>, logs: string[], disposeAll: () => void}}
 */
export function makeCtx() {
  /** @type {Map<string, any>} */
  const tools = new Map()
  /** @type {string[]} */
  const logs = []
  /** @type {Array<() => void>} */
  const disposers = []
  const record = (level) => (message) => { logs.push(`${level}: ${String(message)}`) }
  const ctx = {
    root: {},
    logger: { debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    tools: {
      /**
       * @param {Record<string, any>} definition - tool definition.
       * @returns {() => void} disposer.
       */
      register(definition) {
        if (tools.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered`)
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
  }
  return {
    ctx,
    tools,
    logs,
    disposeAll() {
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch { /* teardown noise */ }
      }
    },
  }
}

/**
 * Write an executable script that records the opened URL to a file.
 * @param {string} dir - directory.
 * @returns {string} script path.
 */
export function makeBrowserScript(dir) {
  const path = join(dir, 'open-browser.sh')
  writeFileSync(path, '#!/bin/sh\nprintf "%s" "$1" > "$BROWSER_URL_FILE"\n', 'utf8')
  chmodSync(path, 0o755)
  return path
}

/**
 * Mount the plugin with a test config.
 * @param {Record<string, any>} config - plugin config.
 * @returns {Promise<{ctx: Record<string, any>, tools: Map<string, any>, logs: string[],
 *   disposeAll: () => void}>}
 */
export async function startPlugin(config) {
  const harness = makeCtx()
  await apply(harness.ctx, config)
  return harness
}

/**
 * Poll until a file exists and is non-empty.
 * @param {string} path - file path.
 * @param {number} [timeoutMs] - budget.
 * @returns {Promise<string>} file text.
 */
export async function waitForFile(path, timeoutMs = 5_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8')
      if (text.length > 0) return text
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`browser URL was not recorded at ${path}`)
}

/**
 * Invoke the instance's auth tool.
 * @param {Map<string, any>} tools - registered tools.
 * @param {string} serverName - instance namespace.
 * @param {string} action - login | status | logout.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<any>} tool value.
 */
export function callAuth(tools, serverName, action, signal) {
  const tool = tools.get(`${serverName}_mcp_auth`)
  if (tool === undefined) throw new Error(`auth tool ${serverName}_mcp_auth is not registered`)
  return tool.execute({ action }, { signal: signal ?? new AbortController().signal })
}

/**
 * Extract the single text block from a plugin tool value.
 * @param {any} value - tool value.
 * @returns {string} text.
 */
export function textOf(value) {
  const first = Array.isArray(value?.content) ? value.content[0] : undefined
  return typeof first?.text === 'string' ? first.text : ''
}

/**
 * Drive one interactive login end-to-end against the fake servers: start the
 * login action, read the recorded authorization URL, hit the fake AS's
 * auto-approving authorize endpoint, follow its redirect to the loopback
 * callback, and return once the login action settles.
 * @param {{tools: Map<string, any>, serverName: string, urlFile: string}} options
 * @returns {Promise<{authUrl: string, callbackStatus: number, text: string}>}
 */
export async function completeLogin(options) {
  const pending = callAuth(options.tools, options.serverName, 'login')
  pending.catch(() => {}) // The browser driver may still be awaiting the redirect.
  try {
    const authUrl = await waitForFile(options.urlFile)
    const authorizeResponse = await fetch(authUrl, { redirect: 'manual' })
    if (authorizeResponse.status !== 302) {
      throw new Error(`fake AS did not redirect: HTTP ${authorizeResponse.status}`)
    }
    const location = authorizeResponse.headers.get('location')
    if (location === null) throw new Error('fake AS did not return a redirect location')
    const callback = await fetch(location)
    const text = textOf(await pending)
    return { authUrl, callbackStatus: callback.status, text }
  } catch (error) {
    await pending.catch(() => {})
    throw error
  }
}

/**
 * Write a grant directly into the test keychain.
 * @param {{service: string, account: string, path: string}} keychain - item identity.
 * @param {Record<string, unknown>} payload - grant payload.
 */
export async function seedGrant(keychain, payload) {
  const store = new KeychainStore({ service: keychain.service, account: keychain.account, keychainPath: keychain.path })
  await store.write(payload)
}
