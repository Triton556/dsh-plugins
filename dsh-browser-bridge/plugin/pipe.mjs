// Where the browser bridge listens. The native host and every client import this
// file, so both sides always agree on the address.
//
// Windows: a named pipe. Pipes are shared by all accounts of the computer, so the
// name carries a mark of the user. macOS and Linux: a Unix socket in a folder only the user
// can open. macOS limits a socket path to 104 bytes, hence the short fallback.

import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';

const MAX_SOCKET_PATH = 100;

// `name` is a bare name ("dsh-browser-bridge-dev") or a full address.
export function bridgeAddress(name = process.env.DSH_BRIDGE_PIPE, { platform = process.platform, home = homedir(), temp = tmpdir() } = {}) {
  const wanted = String(name || '').trim() || 'dsh-browser-bridge';
  if (platform === 'win32') return /^\\\\[.?]\\/.test(wanted) ? wanted : `\\\\.\\pipe\\${wanted.replace(/^[\\/]+/, '')}-${markOf(home)}`;
  if (wanted.startsWith('/')) return wanted;
  const socket = path.posix.join(home, '.dsh-browser-bridge', `${wanted}.sock`);
  if (Buffer.byteLength(socket) < MAX_SOCKET_PATH) return socket;
  return path.posix.join(temp.length < 60 ? temp : '/tmp', `dsh-bb-${markOf(home)}`, `${wanted.replace('dsh-browser-bridge', 'b')}.sock`);
}

// Version 1 listened on Windows under the bare name. The list of pipes shows it
// without connecting, so its own clients are not disturbed.
export function versionOneListens(name = process.env.DSH_BRIDGE_PIPE) {
  if (process.platform !== 'win32') return false;
  try { return readdirSync('\\\\.\\pipe\\').includes(String(name || '').trim() || 'dsh-browser-bridge'); } catch { return false; }
}

const markOf = (home) => createHash('sha256').update(home.toLowerCase() + userName()).digest('hex').slice(0, 8);

function userName() {
  try { return userInfo().username; } catch { return ''; }
}

export const channelAddress = (channel, options) => bridgeAddress(channel === 'dev' ? 'dsh-browser-bridge-dev' : 'dsh-browser-bridge', options);
