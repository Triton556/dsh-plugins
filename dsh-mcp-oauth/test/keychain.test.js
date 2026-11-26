/**
 * Keychain storage tests against an isolated temporary keychain.
 *
 * @module dsh-mcp-oauth/test/keychain
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { KeychainStore } from '../src/keychain.js'
import { makeTempKeychain } from './helpers/harness.js'

/**
 * These cases need the macOS `security` CLI; elsewhere they are skipped.
 */
const keychainTest = process.platform === 'darwin'
  ? test
  : (name) => test(name, { skip: 'requires the macOS Keychain' }, () => {})

keychainTest('roundtrip, replace, remove and missing read', async () => {
  const keychain = makeTempKeychain()
  const store = new KeychainStore({
    service: 'dsh-mcp-oauth-test',
    account: 'roundtrip',
    keychainPath: keychain.path,
  })
  try {
    assert.equal(await store.read(), undefined)
    await store.write({ v: 1, accessToken: 'a1', refreshToken: 'r1' })
    assert.deepEqual(await store.read(), { v: 1, accessToken: 'a1', refreshToken: 'r1' })
    await store.write({ v: 1, accessToken: 'a2', refreshToken: 'r2' })
    assert.deepEqual(await store.read(), { v: 1, accessToken: 'a2', refreshToken: 'r2' })
    await store.remove()
    assert.equal(await store.read(), undefined)
    await store.remove() // removing twice is fine
  } finally {
    keychain.cleanup()
  }
})

keychainTest('a corrupted item fails loudly', async () => {
  const keychain = makeTempKeychain()
  const store = new KeychainStore({
    service: 'dsh-mcp-oauth-test',
    account: 'corrupt',
    keychainPath: keychain.path,
  })
  try {
    const written = spawnSync('security', ['-i'], {
      input: `add-generic-password -a corrupt -s dsh-mcp-oauth-test -w not-base64-json -U ${keychain.path}\n`,
      encoding: 'utf8',
    })
    assert.equal(written.status, 0)
    await assert.rejects(store.read(), /corrupted/u)
  } finally {
    keychain.cleanup()
  }
})

keychainTest('unsafe item names are rejected before touching the CLI', () => {
  assert.throws(
    () => new KeychainStore({ service: 'bad name', account: 'x' }),
    /safe name/u,
  )
  assert.throws(
    () => new KeychainStore({ service: 'svc', account: 'bad;name' }),
    /safe name/u,
  )
})
