// What a developer sees in the tools of the browser: messages and errors of the page, and
// its requests. Chrome repeats the messages of the present page when they are asked for;
// requests are noted from the moment the bridge came to the tab, so reload the page to see
// all of them.

import { send } from '../debugger.js';
import { clip, quietly, sleep } from '../util.js';

const KEPT = 300;
const REPLAY_MS = 200;
const WRITTEN_MS = 5000; // a busy page takes its time to write out an object

// Addresses often carry keys, and messages carry addresses. Their values are nobody's
// business in a chat, so this goes over every text on its way there. A name counts by its
// parts: "api_key" and "accessToken" are secret, "side" and "shipping" are not.
const SECRET_PART = /key$|^(auth|authcode|authorization|code|csrf|jwt|nonce|oauth|otp|pass|passcode|passphrase|pin|pwd|sid|sig|signature|ticket|xsrf)$/i;
const SECRET_WITHIN = /token|secret|passw|session|sessid|credential/i;
const isSecret = (name) => SECRET_WITHIN.test(name) || name.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[^a-z\d]+/i).some((part) => SECRET_PART.test(part));
const decoded = (text) => { try { return decodeURIComponent(text); } catch { return text; } };

export function withoutSecrets(text) {
  return String(text)
    .replace(/(\w:\/\/)[^\s/?#@'"]*@/g, '$1') // https://name:password@…
    .replace(/([?&#;])([^\s?&#;=/'"]+)=([^\s?&#;'"<>)]*)/g, (all, before, name, value) => {
      // An address inside an address, such as the page to go back to after signing in.
      const inner = decoded(value);
      const secret = isSecret(decoded(name)) || value.length > 60 || (inner !== value && withoutSecrets(inner) !== inner);
      return secret ? `${before}${name}=…` : all;
    });
}
export const cleanAddress = (address) => clip(withoutSecrets(address), 240);

export function session(tab) {
  tab.traffic = new Map();
  tab.hearers.add((method, params) => {
    if (method === 'Network.requestWillBeSent') {
      if (tab.traffic.size >= KEPT) tab.traffic.delete(tab.traffic.keys().next().value);
      tab.traffic.set(params.requestId, { method: params.request.method, url: cleanAddress(params.request.url), type: String(params.type || 'Other').toLowerCase(), at: params.timestamp, begun: Date.now(), loader: params.loaderId });
      return;
    }
    // What the page before had asked for is not awaited any more (settle.js).
    if (method === 'Page.frameNavigated' && !params.frame.parentId) for (const one of tab.traffic.values()) if (one.loader !== params.frame.loaderId) one.left = true;
    const one = tab.traffic.get(params && params.requestId);
    if (!one) return;
    if (method === 'Network.responseReceived') Object.assign(one, { status: params.response.status });
    else if (method === 'Network.loadingFinished') one.ms = Math.round((params.timestamp - one.at) * 1000);
    else if (method === 'Network.loadingFailed') Object.assign(one, { failed: params.blockedReason || params.errorText || 'failed', ms: Math.round((params.timestamp - one.at) * 1000) });
  });
}

const LEVEL = { warning: 'warning', error: 'error', assert: 'error', info: 'info', debug: 'debug' };
// An object in a message is written out by Chrome under the rule that nothing of the page
// may change by it; what cannot be written that way keeps its short name.
async function said(tab, value, sessionId) {
  if (value.value !== undefined) return typeof value.value === 'string' ? value.value : JSON.stringify(value.value);
  if (value.objectId && value.type === 'object' && !['error', 'node', 'regexp', 'date', 'promise'].includes(value.subtype)) {
    const answer = await quietly(() => send(tab, 'Runtime.callFunctionOn', { objectId: value.objectId, functionDeclaration: 'function () { return JSON.stringify(this); }', returnByValue: true, throwOnSideEffect: true }, { sessionId, timeoutMs: WRITTEN_MS }));
    if (answer && answer.result && typeof answer.result.value === 'string') return clip(answer.result.value, 300);
  }
  return value.unserializableValue || value.description || value.type;
}
const whereOf = (trace, url, line) => { const top = trace && trace.callFrames && trace.callFrames[0]; const from = cleanAddress((top ? top.url : url) || ''); const at = top ? top.lineNumber : line; return from ? `${from.split('/').slice(-1)[0] || from}:${(at || 0) + 1}` : ''; };

async function messages(tab) {
  const found = [];
  const add = (level, text, where, at) => found.push({ level, text, ...(where ? { where } : {}), at });
  const hear = (method, params, sessionId) => {
    if (method === 'Runtime.consoleAPICalled') add(LEVEL[params.type] || 'log', Promise.all(params.args.map((one) => said(tab, one, sessionId))).then((texts) => texts.join(' ')), whereOf(params.stackTrace), params.timestamp);
    else if (method === 'Runtime.exceptionThrown') { const { exceptionDetails: one, timestamp } = params; add('error', (one.exception && one.exception.description) || one.text, whereOf(one.stackTrace, one.url, one.lineNumber), timestamp); }
    else if (method === 'Log.entryAdded') add(params.entry.level === 'verbose' ? 'debug' : params.entry.level, `${params.entry.text}${params.entry.url ? ` ${cleanAddress(params.entry.url)}` : ''}`, '', params.entry.timestamp);
  };
  tab.hearers.add(hear);
  try {
    for (const domain of ['Runtime', 'Log']) { await send(tab, `${domain}.disable`).catch(() => {}); await send(tab, `${domain}.enable`); }
    await sleep(REPLAY_MS);
    for (const one of found) one.text = clip(withoutSecrets(await one.text), 600);
  } finally {
    tab.hearers.delete(hear);
    for (const domain of ['Runtime', 'Log']) await send(tab, `${domain}.disable`).catch(() => {});
  }
  return found.sort((a, b) => a.at - b.at).map(({ at, begun, loader, left, ...one }) => one);
}

export const commands = ({ readTab }) => ({
  log: (request) => readTab(request, async (tab) => {
    const all = await messages(tab);
    const list = request.args.errors ? all.filter((one) => ['error', 'warning'].includes(one.level)) : all;
    return { messages: list.slice(-100), total: list.length };
  }),

  requests: (request) => readTab(request, async (tab) => {
    const { match, failed } = request.args;
    const list = [...tab.traffic.values()].filter((one) => (!match || one.url.includes(match)) && (!failed || one.failed || one.status >= 400)).map(({ at, begun, loader, left, ...one }) => one);
    return { requests: list.slice(-100), total: list.length };
  }),
});
