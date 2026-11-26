/**
 * macOS Keychain storage for one MCP server's OAuth grant.
 *
 * Tokens live in a single generic-password item addressed by
 * `service` + `account`. Writes go through `security -i` on stdin, so the value
 * never appears in a process argument list; reads use `find-generic-password -w`
 * and the value is never logged. The payload is base64url(JSON) so it survives
 * the `security -i` command grammar without quoting.
 *
 * @module dsh-mcp-oauth/keychain
 */

import { spawn } from 'node:child_process'

const SECURITY_PATH = '/usr/bin/security'
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/
const SAFE_VALUE = /^[A-Za-z0-9_-]+$/

/**
 * Create a fresh Keychain store for one server.
 */
export class KeychainStore {
  /**
   * @param {{service: string, account: string, keychainPath?: string, securityPath?: string, timeoutMs?: number}} options
   *   item identity, an optional explicit keychain (tests), and the CLI path.
   */
  constructor(options) {
    if (!SAFE_NAME.test(options.service)) throw new TypeError(`keychain service "${options.service}" is not a safe name`)
    if (!SAFE_NAME.test(options.account)) throw new TypeError(`keychain account "${options.account}" is not a safe name`)
    if (options.keychainPath !== undefined && typeof options.keychainPath !== 'string') {
      throw new TypeError('keychain keychainPath must be a string')
    }
    this.service = options.service
    this.account = options.account
    this.keychainPath = options.keychainPath
    this.securityPath = options.securityPath ?? SECURITY_PATH
    this.timeoutMs = options.timeoutMs ?? 10_000
  }

  /**
   * Read and decode the stored grant.
   * @returns {Promise<Record<string, unknown> | undefined>} the payload, or undefined when absent.
   */
  async read() {
    const raw = await this.#readRaw()
    if (raw === undefined) return undefined
    let parsed
    try {
      parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    } catch (error) {
      throw new Error('the stored MCP credential is corrupted; run the login action again', { cause: error })
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('the stored MCP credential is corrupted; run the login action again')
    }
    return parsed
  }

  /**
   * Write a grant, replacing any previous item for the same service/account.
   * @param {Record<string, unknown>} payload - JSON-serializable grant.
   */
  async write(payload) {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    if (!SAFE_VALUE.test(encoded)) throw new Error('the credential payload could not be encoded safely')
    const command = `${[
      'add-generic-password',
      '-a', this.account,
      '-s', this.service,
      '-w', encoded,
      '-U',
      ...(this.keychainPath === undefined ? [] : [this.keychainPath]),
    ].join(' ')}\n`
    const result = await this.#run(['-i'], command)
    if (result.code !== 0) {
      throw new Error(`security could not store the MCP credential (exit ${result.code}): ${sanitize(result.stderr)}`)
    }
    const stored = await this.#readRaw()
    if (stored !== encoded) {
      throw new Error('security reported success but the stored MCP credential does not match the written value')
    }
  }

  /** Remove the stored grant; missing is not an error. */
  async remove() {
    const args = [
      'delete-generic-password',
      '-a', this.account,
      '-s', this.service,
      ...(this.keychainPath === undefined ? [] : [this.keychainPath]),
    ]
    const result = await this.#run(args)
    // 44 is "item could not be found", the desired postcondition.
    if (result.code !== 0 && result.code !== 44) {
      throw new Error(`security could not delete the MCP credential (exit ${result.code}): ${sanitize(result.stderr)}`)
    }
  }

  /** @returns {Promise<string | undefined>} the raw stored value. */
  async #readRaw() {
    const args = [
      'find-generic-password',
      '-a', this.account,
      '-s', this.service,
      '-w',
      ...(this.keychainPath === undefined ? [] : [this.keychainPath]),
    ]
    const result = await this.#run(args)
    if (result.code === 44) return undefined
    if (result.code !== 0) {
      throw new Error(`security could not read the MCP credential (exit ${result.code}): ${sanitize(result.stderr)}`)
    }
    return result.stdout.replace(/[\r\n]+$/u, '')
  }

  /**
   * Run the security CLI. The input (which may carry a secret) is never logged.
   * @param {string[]} args - arguments.
   * @param {string} [input] - stdin for `security -i`.
   * @returns {Promise<{code: number, stdout: string, stderr: string}>}
   */
  #run(args, input) {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(this.securityPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (error) {
        reject(error)
        return
      }
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(value)
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish(reject, new Error('security did not answer in time'))
      }, this.timeoutMs)
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk) => { stdout += chunk })
      child.stderr?.on('data', (chunk) => { stderr += chunk })
      child.on('error', (error) => finish(reject, error))
      child.on('close', (code) => finish(resolve, { code: code ?? 1, stdout, stderr }))
      if (input !== undefined) child.stdin?.end(input)
      else child.stdin?.end()
    })
  }
}

/**
 * Trim CLI diagnostics so an error message stays short.
 * @param {string} text - stderr.
 * @returns {string} bounded single-line text.
 */
function sanitize(text) {
  return text.trim().replace(/\s+/gu, ' ').slice(0, 200)
}
