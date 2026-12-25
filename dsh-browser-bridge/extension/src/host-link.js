// The connection to the native host: one message in, one answer out.

import { BridgeError, toWire } from './errors.js';
import { cancel, cancelAll, execute, PROTOCOL_VERSION } from './commands.js';
import { hostServes } from './comments/index.js';

const MAX_REPLY_BYTES = 24 * 1024 * 1024;
// The dev build has its own name, so both builds can live in one Chrome.
const HOST_NAME = / Dev$/.test(chrome.runtime.getManifest().name) ? 'com.dsh.browser.dev' : 'com.dsh.browser';

// What the installer of a newer release asks an older extension; it has to work always.
const ACROSS_VERSIONS = new Set(['overview', 'extension.reload']);

const FIRST_RETRY_MS = 200; // agents at work wait for this
const LONGEST_RETRY_MS = 15000;
const STEADY_MS = 1000;     // a host that ends sooner each time is asked for less and less often

let port = null;
let retry = null;
let retryMs = FIRST_RETRY_MS;
// For the log of the host: did Chrome stop the worker, or did only the connection end, and why.
let fresh = true;
let ended = null;

export function connect() {
  if (port) return;
  clearTimeout(retry);
  retry = null;
  try { port = chrome.runtime.connectNative(HOST_NAME); }
  catch { port = null; reconnectLater(); return; }
  const own = port;
  const since = Date.now();
  port.onMessage.addListener((message) => {
    if (message?.type === 'place') hostServes(message.serving); else answer(message, own);
  });
  port.onDisconnect.addListener(() => {
    ended = chrome.runtime.lastError?.message || 'no reason given'; // reading it also keeps Chrome from logging an error
    if (Date.now() - since > STEADY_MS) retryMs = FIRST_RETRY_MS;
    cancelAll(); // whoever asked is gone with the host
    port = null;
    reconnectLater();
  });
  port.postMessage({ id: 'hello', ok: true, data: { version: chrome.runtime.getManifest().version, protocol: PROTOCOL_VERSION, fresh, ended } });
  fresh = false;
}

function reconnectLater() {
  if (retry) return;
  retry = setTimeout(() => { retry = null; connect(); }, retryMs);
  retryMs = Math.min(retryMs * 2, LONGEST_RETRY_MS);
}

export function keepAlive() {
  if (!port) { connect(); return; }
  try { port.postMessage({ id: 'keepalive', ok: true }); }
  catch { port = null; connect(); }
}

async function answer(message, asked) {
  if (!message || message.type) return;
  if (message.op === 'cancel') { cancel(message.id); return; }
  let reply;
  if (message.v !== PROTOCOL_VERSION && !ACROSS_VERSIONS.has(message.op)) reply = outdatedPlugin(message);
  else {
    try { reply = { id: message.id, ok: true, data: await execute(message) }; }
    catch (error) { reply = { id: message.id, ok: false, error: toWire(error) }; }
  }
  if (port !== asked) return; // the next host knows nothing of this request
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
  if (message.op) return { id: message.id, ok: false, error: { code: 'PROTOCOL_MISMATCH', message: 'the plugin and the extension are from different releases', next: 'Ask the user to press Reload on DSH Browser Bridge in chrome://extensions and to restart DeepSeek Harness.' } };
  if (message.cmd === 'ping') return { id: message.id, ok: true, data: { ok: true, host: HOST_NAME, attached: [], claimed: [], tabs: [] } };
  const text = 'PROTOCOL_MISMATCH: the browser extension is newer than the DSH plugin. Ask the user to restart DeepSeek Harness.';
  return { id: message.id, ok: false, code: 'PROTOCOL_MISMATCH', error: text };
}
