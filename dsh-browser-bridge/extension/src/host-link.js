// The connection to the native host: one message in, one answer out.

import { BridgeError, toWire } from './errors.js';
import { cancel, execute, PROTOCOL_VERSION } from './commands.js';

const MAX_REPLY_BYTES = 24 * 1024 * 1024;
// The dev build has its own name, so both builds can live in one Chrome.
const HOST_NAME = / Dev$/.test(chrome.runtime.getManifest().name) ? 'com.dsh.browser.dev' : 'com.dsh.browser';

let port = null;
let retry = null;
let retryMs = 1000;

export function connect() {
  if (port) return;
  clearTimeout(retry);
  retry = null;
  try { port = chrome.runtime.connectNative(HOST_NAME); }
  catch { port = null; reconnectLater(); return; }
  port.onMessage.addListener((message) => {
    retryMs = 1000;
    answer(message);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // reading it keeps Chrome from logging an error
    port = null;
    reconnectLater();
  });
  port.postMessage({ id: 'hello', ok: true, data: { version: chrome.runtime.getManifest().version, protocol: PROTOCOL_VERSION } });
}

function reconnectLater() {
  if (retry) return;
  retry = setTimeout(() => { retry = null; connect(); }, retryMs);
  retryMs = Math.min(retryMs * 2, 15000);
}

export function keepAlive() {
  if (!port) { connect(); return; }
  try { port.postMessage({ id: 'keepalive', ok: true }); }
  catch { port = null; connect(); }
}

async function answer(message) {
  if (!message || message.type) return;
  if (message.op === 'cancel') { cancel(message.id); return; }
  let reply;
  if (message.v !== PROTOCOL_VERSION) reply = outdatedPlugin(message);
  else {
    try { reply = { id: message.id, ok: true, data: await execute(message) }; }
    catch (error) { reply = { id: message.id, ok: false, error: toWire(error) }; }
  }
  if (!port) return;
  let size = 0;
  try { size = new TextEncoder().encode(JSON.stringify(reply)).length; } catch { /* sent below */ }
  if (size > MAX_REPLY_BYTES) {
    reply = { id: message.id, ok: false, error: toWire(new BridgeError('RESULT_TOO_LARGE', `the answer takes ${Math.round(size / 1048576)} MB`, { next: 'Ask for less: a smaller limit, a query, a ref, or a JPEG screenshot.' })) };
  }
  try { port.postMessage(reply); } catch { /* the host is gone; its client gets an error there */ }
}

// A DSH that still runs the previous plugin must not act on a page by the old
// rules. Its status line keeps working until DSH is restarted.
function outdatedPlugin(message) {
  if (message.cmd === 'ping') return { id: message.id, ok: true, data: { ok: true, host: HOST_NAME, attached: [], claimed: [], tabs: [] } };
  const text = 'PROTOCOL_MISMATCH: the browser extension is newer than the DSH plugin. Ask the user to restart DeepSeek Harness.';
  return { id: message.id, ok: false, code: 'PROTOCOL_MISMATCH', error: text };
}
