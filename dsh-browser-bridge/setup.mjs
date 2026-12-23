#!/usr/bin/env node
// Prepares, registers and checks the browser side of the bridge on this computer.
//
//   node setup.mjs prepare  [--channel=dev]   write the generated files
//   node setup.mjs register [--channel=dev]   tell Chrome where the host is
//   node setup.mjs check    [--channel=dev]   look only; exit code 0 means ready
//
// The dev channel is a complete second bridge with its own extension id, host
// name and address. It lets a new version run beside the installed one.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBroker } from './plugin/broker.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WINDOWS = process.platform === 'win32';
const MAC = process.platform === 'darwin';

export function layout(channel = 'default', root = ROOT) {
  const dev = channel === 'dev';
  const base = dev ? path.join(root, 'dev') : root;
  const hostName = dev ? 'com.dsh.browser.dev' : 'com.dsh.browser';
  return {
    root, dev, channel, hostName,
    extension: path.join(base, 'extension'),
    launcher: path.join(base, 'host', WINDOWS ? 'launch.cmd' : 'launch.sh'),
    manifest: path.join(base, 'host', `${hostName}.json`),
    run: path.join(root, 'host', 'run.mjs'),
    pipe: dev ? 'dsh-browser-bridge-dev' : 'dsh-browser-bridge',
  };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function write(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
  if (mode) fs.chmodSync(file, mode);
  return true;
}

// Chrome derives the extension id from the public key in the manifest.
export function extensionId(manifest) {
  const hash = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest();
  return [...hash.subarray(0, 16).toString('hex')].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

// Prefer the Node on PATH as the user calls it: its real location carries the
// version number under Homebrew and disappears with the next upgrade.
export function findNode() {
  const found = spawnSync(WINDOWS ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true });
  const first = (found.stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first || (process.versions.electron ? null : process.execPath);
}

const DSH_APP = WINDOWS
  ? '%LOCALAPPDATA%\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe'
  : '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';

// Chrome starts the host without the PATH of a terminal, so the launcher names
// Node by its full path and falls back to the Node inside DSH.
export function launcherText({ launcher, run, channel }, node = findNode()) {
  const argument = `--channel=${channel}`;
  if (WINDOWS) {
    const script = `%~dp0${path.relative(path.dirname(launcher), run)}`;
    const ascii = /^[\x20-\x7e]*$/.test(node || '');
    return [
      '@echo off', ...(ascii ? [] : ['chcp 65001 >nul']),
      ...(node ? [`if exist "${node}" (`, `  "${node}" "${script}" ${argument} %*`, '  exit /b', ')'] : []),
      'set ELECTRON_RUN_AS_NODE=1', `"${DSH_APP}" "${script}" ${argument} %*`, '',
    ].join('\r\n');
  }
  const quote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
  const candidates = [...new Set([node, '/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].filter(Boolean))];
  return [
    '#!/bin/sh', `for node in ${candidates.map(quote).join(' ')}; do`,
    `  [ -x "$node" ] && exec "$node" ${quote(run)} ${argument} "$@"`, 'done',
    `ELECTRON_RUN_AS_NODE=1 exec ${quote(DSH_APP)} ${quote(run)} ${argument} "$@"`, '',
  ].join('\n');
}

export function prepare(channel = 'default', root = ROOT) {
  const place = layout(channel, root);
  const source = path.join(root, 'extension');
  if (place.dev) {
    fs.rmSync(place.extension, { recursive: true, force: true });
    fs.cpSync(source, place.extension, { recursive: true });
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.name += ' Dev'; // the extension picks its host by this suffix
    manifest.key = fs.readFileSync(path.join(root, 'dev-extension-key.txt'), 'utf8').trim();
    write(path.join(place.extension, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  const id = extensionId(readJson(path.join(place.extension, 'manifest.json')));
  write(place.launcher, launcherText(place), 0o755);
  write(place.manifest, JSON.stringify({
    name: place.hostName, description: 'DSH Browser Bridge native host', path: place.launcher, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`],
  }, null, 2) + '\n');
  return { ...place, id };
}

const registryKey = (hostName) => `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`;
const chromeHosts = (home = os.homedir()) => path.join(home, ...(MAC ? ['Library', 'Application Support', 'Google', 'Chrome'] : ['.config', 'google-chrome']), 'NativeMessagingHosts');

export function registeredManifest({ hostName }) {
  if (WINDOWS) {
    const answer = spawnSync('reg', ['query', registryKey(hostName), '/ve'], { encoding: 'utf8', windowsHide: true });
    const [, value] = /REG_SZ\s+(.+?)\s*$/m.exec(answer.stdout || '') || [];
    return value || null;
  }
  const file = path.join(chromeHosts(), `${hostName}.json`);
  return fs.existsSync(file) ? file : null;
}

export function register(channel = 'default', root = ROOT) {
  const place = prepare(channel, root);
  if (WINDOWS) {
    const answer = spawnSync('reg', ['add', registryKey(place.hostName), '/ve', '/t', 'REG_SZ', '/d', place.manifest, '/f'], { encoding: 'utf8', windowsHide: true });
    if (answer.status !== 0) throw new Error(`the registry entry was not written: ${(answer.stderr || '').trim()}`);
  } else {
    // Chrome on a Mac reads the manifest from its own folder, so it is a copy.
    write(path.join(chromeHosts(), `${place.hostName}.json`), fs.readFileSync(place.manifest, 'utf8'), 0o644);
  }
  return place;
}

// Every item: { ok, text, next }. Nothing is changed.
export async function check(channel = 'default', root = ROOT) {
  const place = layout(channel, root);
  const items = [];
  const add = (ok, text, next) => items.push({ ok, text, ...(ok ? {} : { next }) });
  const setup = `node ${path.relative(process.cwd(), path.join(root, 'setup.mjs')) || 'setup.mjs'}`;
  const flag = place.dev ? ' --channel=dev' : '';

  const have = [place.launcher, place.manifest, path.join(place.extension, 'manifest.json')].every((file) => fs.existsSync(file));
  add(have, 'generated files', `run: ${setup} prepare${flag}`);
  if (have) add(fs.readFileSync(place.launcher, 'utf8') === launcherText(place), 'launcher matches this computer', `run: ${setup} prepare${flag}`);

  const registered = registeredManifest(place);
  let points = null;
  try { points = registered && readJson(registered).path; } catch { /* reported below */ }
  const same = points && path.resolve(points).toLowerCase() === path.resolve(place.launcher).toLowerCase();
  add(Boolean(same), points && !same ? `Chrome uses the host of another copy: ${points}` : 'Chrome knows the host', `the user runs: ${setup} register${flag}`);

  const broker = createBroker({ pipe: process.env.DSH_BRIDGE_PIPE || place.pipe });
  try {
    const { host, extension } = await broker.versions();
    const { version } = readJson(path.join(root, 'plugin', 'package.json'));
    add(host.version === version, `host ${host.version}`, 'press Reload on DSH Browser Bridge in chrome://extensions');
    add(extension.version === version, `extension ${extension.version}`, 'press Reload on DSH Browser Bridge in chrome://extensions');
  } catch (error) {
    add(false, `no answer from Chrome: ${error.code} ${error.message}`, error.code === 'PROTOCOL_MISMATCH'
      ? 'press Reload on DSH Browser Bridge in chrome://extensions'
      : `open Chrome; in chrome://extensions switch on Developer mode and load the folder ${place.extension}`);
  } finally { broker.close(); }
  return items;
}

async function main([command, ...rest]) {
  const channel = rest.includes('--channel=dev') ? 'dev' : 'default';
  if (command === 'prepare' || command === 'register') {
    const place = command === 'prepare' ? prepare(channel) : register(channel);
    console.log(`${command === 'prepare' ? 'Prepared' : 'Registered'} the ${channel} bridge. Extension ${place.id}\n${place.extension}`);
    return 0;
  }
  if (command === 'check') {
    const items = await check(channel);
    for (const { ok, text, next } of items) console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}${next ? `\n     ${next}` : ''}`);
    return items.every((item) => item.ok) ? 0 : 1;
  }
  console.error('usage: node setup.mjs prepare|register|check [--channel=dev]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
