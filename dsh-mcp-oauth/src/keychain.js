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
    for (const name of [options.service, options.account]) {
      if (typeof name !== 'string' || !SAFE_NAME.test(name)) throw new TypeError('keychain item requires a safe name')
    }
    // security -i parses its own command language, including the final path.
    if (options.keychainPath !== undefined && (typeof options.keychainPath !== 'string' ||
        !/^\/[a-zA-Z0-9._/ -]+$/u.test(options.keychainPath))) {
      throw new TypeError('keychainPath must be a safe absolute path')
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
      const bytes = Buffer.from(raw, 'base64url')
      if (bytes.toString('base64url') !== raw) throw new Error()
      parsed = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new Error('the stored MCP credential is corrupted; run the login action again')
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
      ...(this.keychainPath === undefined ? [] : [`"${this.keychainPath}"`]),
    ].join(' ')}\n`
    const result = await this.#run(['-i'], command)
    if (result.code !== 0) {
      throw new Error(`security could not store the MCP credential (exit ${result.code})`)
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
      throw new Error(`security could not delete the MCP credential (exit ${result.code})`)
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
      throw new Error(`security could not read the MCP credential (exit ${result.code})`)
    }
    return result.stdout.replace(/[\r\n]+$/u, '')
  }

  /**
   * Run the security CLI. The input (which may carry a secret) is never logged.
   * @param {string[]} args - arguments.
   * @param {string} [input] - stdin for `security -i`.
   * @returns {Promise<{code: number, stdout: string}>}
   */
  #run(args, input) {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(this.securityPath, args, { stdio: ['pipe', args[0] === 'find-generic-password' ? 'pipe' : 'ignore', 'ignore'] })
      } catch (error) {
        reject(error)
        return
      }
      let stdout = ''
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
      child.stdout?.on('data', (chunk) => { stdout += chunk })
      child.stdin.on('error', () => finish(reject, new Error('security could not receive input')))
      child.on('error', (error) => finish(reject, error))
      child.on('close', (code) => finish(resolve, { code: code ?? 1, stdout }))
      if (input !== undefined) child.stdin?.end(input)
      else child.stdin?.end()
    })
  }
}
