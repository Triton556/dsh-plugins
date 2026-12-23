// The one connection from this DSH process to the browser.
//
// All agents of the process share it; every request says which agent asks. The
// first exchange compares versions, so parts from different releases never act on
// a page together.

import net from 'node:net';
import { bridgeAddress } from './pipe.mjs';

export const PROTOCOL_VERSION = 2;
const CONNECT_MS = 5000;
const HELLO_MS = 15000;
const GRACE_MS = 3000;       // the extension reports its own deadline first
const DEFAULT_DEADLINE_MS = 15000;
const MAX_REQUEST = 890 * 1024; // the host takes 900 KB, Chrome 1 MB

export class BridgeFailure extends Error {
  constructor({ code, message, next, data }) {
    super(message);
    this.code = code;
    this.next = next;
    this.data = data;
  }
}

const NOT_RUNNING = {
  code: 'BROWSER_NOT_RUNNING',
  message: 'Chrome is closed, or its DSH Browser Bridge extension is off',
  next: 'Ask the user to open Chrome and check the extension in chrome://extensions. Do not start Chrome with a debugging port.',
};

// The request had left, so nobody can say that nothing happened.
const UNKNOWN_OUTCOME = (message) => ({ code: 'UNCERTAIN', message, next: 'Read the tab before you repeat anything: the action may have happened or may still happen.' });

export function createBroker({ pipe, connect = net.connect } = {}) {
  let link = null;   // promise of { socket, waiting, versions }
  let nextId = 0;
  let profile = null; // the Chrome profile the agents of this process work in

  function open() {
    const address = bridgeAddress(pipe);
    const waiting = new Map();
    return new Promise((resolve, reject) => {
      const socket = connect(address);
      socket.unref?.();
      let rest = '';
      const timer = setTimeout(() => { socket.destroy(); reject(new BridgeFailure(NOT_RUNNING)); }, CONNECT_MS);
      const lost = () => {
        clearTimeout(timer);
        if (link === own) link = null;
        for (const entry of waiting.values()) entry.fail(entry.acting ? UNKNOWN_OUTCOME('the connection to Chrome was lost during the action') : NOT_RUNNING);
        waiting.clear();
        reject(new BridgeFailure(NOT_RUNNING));
      };
      socket.setEncoding('utf8');
      socket.on('error', (error) => {
        if (error.code === 'EACCES' || error.code === 'EPERM') reject(new BridgeFailure({ code: 'BRIDGE_DENIED', message: 'the system does not let DSH reach the browser bridge', next: 'DSH and Chrome have to run under the same account, neither as administrator.' }));
        lost();
      });
      socket.on('close', lost);
      socket.on('data', (text) => {
        rest += text;
        let end;
        while ((end = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, end);
          rest = rest.slice(end + 1);
          let reply;
          try { reply = JSON.parse(line); } catch { continue; }
          const entry = waiting.get(reply.id);
          if (!entry) continue;
          waiting.delete(reply.id);
          entry.done(reply);
        }
      });
      const own = link;
      socket.on('connect', async () => {
        clearTimeout(timer);
        const connection = { socket, waiting };
        try {
          const host = await ask(connection, { op: 'host.info' }, HELLO_MS).catch((error) => { throw error.code === 'UNKNOWN' ? mismatch('the native host') : error; });
          const extension = await ask(connection, { op: 'hello' }, HELLO_MS).catch((error) => { throw error.code === 'UNKNOWN' ? mismatch('the Chrome extension') : error; });
          if (extension.protocol !== PROTOCOL_VERSION) throw mismatch('the Chrome extension');
          profile = profile || extension.profile;
          connection.versions = { host, extension };
          resolve(connection);
        } catch (error) { reject(error); socket.destroy(); }
      });
    });
  }

  const otherProfile = () => new BridgeFailure({
    code: 'BROWSER_CHANGED',
    message: 'another Chrome profile answers now, with other sign-ins and tabs; nothing was sent to it',
    next: 'Ask the user which profile to use. To go on in this one call browser_status. For the earlier one the user opens that Chrome profile and closes the other.',
  });

  const mismatch = (part) => new BridgeFailure({
    code: 'PROTOCOL_MISMATCH',
    message: `${part} is from an older release than this plugin`,
    next: 'Ask the user to press Reload on DSH Browser Bridge in chrome://extensions. If that changes nothing, the extension was loaded from another folder: remove it and load the folder that bootstrap/dsh-plugins.mjs check names.',
  });

  function connection() {
    if (!link) {
      let own;
      own = Promise.resolve().then(open);
      link = own;
      own.catch(() => { if (link === own) link = null; });
    }
    return link;
  }

  function ask({ socket, waiting }, message, timeoutMs, { signal, acting = false } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new BridgeFailure({ code: 'CANCELLED', message: 'the call was cancelled' })); return; }
      const id = `d${++nextId}`;
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); waiting.delete(id); };
      const fail = (error) => { finish(); reject(new BridgeFailure(error)); };
      const cancel = () => { if (!socket.destroyed) socket.write(JSON.stringify({ id, op: 'cancel' }) + '\n'); };
      const abort = () => { cancel(); fail(acting ? UNKNOWN_OUTCOME('the call was cancelled while the page was working') : { code: 'CANCELLED', message: 'the call was cancelled' }); };
      const timer = setTimeout(() => {
        cancel();
        fail(acting
          ? UNKNOWN_OUTCOME('Chrome did not answer in time')
          : { code: 'DEADLINE_EXCEEDED', message: 'Chrome did not answer in time', next: 'Try once more. If it repeats, check browser_status.' });
      }, timeoutMs);
      waiting.set(id, {
        acting, fail,
        done: (reply) => {
          finish();
          if (reply.ok) resolve(reply.data);
          // The host answers this for requests the extension already had.
          else if (acting && reply.error?.code === 'BROWSER_NOT_RUNNING') reject(new BridgeFailure(UNKNOWN_OUTCOME('Chrome or its extension closed during the action')));
          else reject(new BridgeFailure(typeof reply.error === 'object' && reply.error ? reply.error : { code: 'UNKNOWN', message: String(reply.error || 'the browser refused the call') }));
        },
      });
      signal?.addEventListener('abort', abort, { once: true });
      socket.write(JSON.stringify({ v: PROTOCOL_VERSION, id, ...message }) + '\n');
    });
  }

  async function request(message, { signal, acting, deadlineMs = DEFAULT_DEADLINE_MS } = {}) {
    signal?.throwIfAborted();
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_REQUEST) throw new BridgeFailure({ code: 'REQUEST_TOO_LARGE', message: 'this call is larger than 900 KB; nothing was sent', next: 'Send the text in parts.' });
    const live = await connection();
    if (live.versions.extension.profile !== profile) {
      if (message.op !== 'status') throw otherProfile();
      profile = live.versions.extension.profile; // asked for by name: the caller knows
    }
    return ask(live, { ...message, deadlineMs }, deadlineMs + GRACE_MS, { signal, acting });
  }

  return {
    request,
    async versions() { return (await connection()).versions; },
    async hostInfo() { return ask(await connection(), { op: 'host.info' }, HELLO_MS); },
    close() { const last = link; link = null; last?.then(({ socket }) => socket.destroy(), () => {}); },
  };
}

// Asks the extension to read its files again. It works across protocol versions:
// this is what brings an old extension to the version that belongs to the rest.
export function reloadExtension(pipe) {
  return new Promise((resolve) => {
    const socket = net.connect(bridgeAddress(pipe));
    let text = '';
    const done = (ok) => { clearTimeout(timer); socket.destroy(); resolve(ok); };
    const timer = setTimeout(() => done(false), HELLO_MS);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ v: PROTOCOL_VERSION, id: 'reload', op: 'extension.reload' }) + '\n'));
    socket.on('data', (chunk) => {
      text += chunk;
      if (!text.includes('\n')) return;
      try { done(JSON.parse(text.slice(0, text.indexOf('\n'))).ok === true); } catch { done(false); }
    });
    socket.on('error', () => done(false));
    socket.on('close', () => done(false));
  });
}
