// Where the browser bridge listens. The native host and every client import this
// file, so both sides always agree on the address.
//
// Windows: a named pipe. macOS and Linux: a Unix socket in a folder only the user
// can open. macOS limits a socket path to 104 bytes, hence the short fallback.

import { createHash } from 'node:crypto';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';

const MAX_SOCKET_PATH = 100;

// `name` is a bare name ("dsh-browser-bridge-dev") or a full address.
export function bridgeAddress(name = process.env.DSH_BRIDGE_PIPE, { platform = process.platform, home = homedir(), temp = tmpdir() } = {}) {
  const wanted = String(name || '').trim() || 'dsh-browser-bridge';
  if (platform === 'win32') return /^\\\\[.?]\\/.test(wanted) ? wanted : `\\\\.\\pipe\\${wanted.replace(/^[\\/]+/, '')}`;
  if (wanted.startsWith('/')) return wanted;
  const socket = path.posix.join(home, '.dsh-browser-bridge', `${wanted}.sock`);
  if (Buffer.byteLength(socket) < MAX_SOCKET_PATH) return socket;
  const user = createHash('sha256').update(home + userName()).digest('hex').slice(0, 8);
  return path.posix.join(temp.length < 60 ? temp : '/tmp', `dsh-bb-${user}`, `${wanted.replace('dsh-browser-bridge', 'b')}.sock`);
}

function userName() {
  try { return userInfo().username; } catch { return ''; }
}

export const channelAddress = (channel, options) => bridgeAddress(channel === 'dev' ? 'dsh-browser-bridge-dev' : 'dsh-browser-bridge', options);
