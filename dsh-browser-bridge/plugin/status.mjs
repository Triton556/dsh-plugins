// Bridge status for the DSH web indicator.
//
// One short `ping` over the named pipe, done in-process (no child process), with
// a tight timeout and a small shared cache so several open pages polling at the
// same time cost one pipe round trip.

import { connect as netConnect } from 'node:net';

export const PIPE = '\\\\.\\pipe\\dsh-browser-bridge';

// Ask the extension for its state. Resolves with the parsed reply or rejects
// with an Error whose `code` is ENOENT when no native host is listening.
export function pingBridge({ connect = netConnect, pipe = PIPE, timeoutMs = 2000 } = {}) {
  return new Promise((resolve, reject) => {
    const id = 'status-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let buffer = '';
    let done = false;
    const socket = connect(pipe);
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('bridge did not answer in ' + timeoutMs + 'ms'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => { socket.write(JSON.stringify({ id, cmd: 'ping', args: {} }) + '\n'); });
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      let reply;
      try { reply = JSON.parse(buffer.slice(0, newline)); } catch { finish(new Error('invalid reply from bridge')); return; }
      if (!reply || reply.id !== id) { finish(new Error('mismatched reply from bridge')); return; }
      finish(null, reply);
    });
    socket.on('error', (error) => finish(error));
    socket.on('end', () => finish(new Error('bridge closed before replying')));
  });
}

// Normalize a ping result (or failure) into what the indicator renders:
//   { state: 'connected' | 'missing' | 'error', tabs: [{ id, title, attached, claimed }], error? }
// `missing` means no native host is listening: the extension is not loaded,
// disabled, or its host is not registered. Older extensions without `tabs` in
// their ping still report ids.
export function normalizeStatus(reply, error) {
  if (error) {
    const missing = error.code === 'ENOENT';
    return { state: missing ? 'missing' : 'error', tabs: [], error: missing ? undefined : String(error.message || error).slice(0, 200) };
  }
  if (!reply || reply.ok !== true) {
    return { state: 'error', tabs: [], error: String((reply && reply.error) || 'bridge error').slice(0, 200) };
  }
  const data = reply.data || {};
  let tabs;
  if (Array.isArray(data.tabs)) {
    tabs = data.tabs.map((t) => ({ id: t.id, title: String(t.title || '').slice(0, 120), attached: !!t.attached, claimed: !!t.claimed }));
  } else {
    const attached = new Set(Array.isArray(data.attached) ? data.attached : []);
    const claimed = new Set(Array.isArray(data.claimed) ? data.claimed : []);
    tabs = [...new Set([...attached, ...claimed])].map((id) => ({ id, title: '', attached: attached.has(id), claimed: claimed.has(id) }));
  }
  return { state: 'connected', rev: typeof data.rev === 'string' ? data.rev : undefined, tabs };
}

// Shared, short-lived cache: concurrent callers share one in-flight ping.
export function createStatusReader({ ping = pingBridge, ttlMs = 3000, now = Date.now } = {}) {
  let cached = null;
  let cachedAt = 0;
  let inflight = null;
  return function read() {
    if (cached && now() - cachedAt < ttlMs) return Promise.resolve(cached);
    if (inflight) return inflight;
    inflight = ping()
      .then((reply) => normalizeStatus(reply, null), (error) => normalizeStatus(null, error))
      .then((status) => { cached = { ...status, at: now() }; cachedAt = now(); inflight = null; return cached; });
    return inflight;
  };
}
