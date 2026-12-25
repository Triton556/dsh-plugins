// The one connection from this DSH process to the browser.
//
// All agents of the process share it; every request says which agent asks. The
// first exchange compares versions, so parts from different releases never act on
// a page together.

import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { bridgeAddress, versionOneListens } from './pipe.mjs';

export const PROTOCOL_VERSION = 3;
const CONNECT_MS = 5000;
const HELLO_MS = 15000;
const GRACE_MS = 3000;       // the extension reports its own deadline first
// Chrome may stop the extension at any time and starts it again within a second or two. An
// agent at work must not hear of that, but one whose user has closed Chrome must not wait long.
const BACK_MS = 10000;
const READING = { acting: false };
const BACK_LOOK_MS = 100;
const MOST_TURNS = 5;
const LEAST_MS = 2000; // what a repeated question gets at least
const DEFAULT_DEADLINE_MS = 15000;
const MAX_REQUEST = 890 * 1024; // the host takes 900 KB, Chrome 1 MB

export class BridgeFailure extends Error {
  constructor({ code, message, next, data, again }) {
    super(message);
    this.code = code;
    this.next = next;
    this.data = data;
    if (again) this.again = true; // nothing was done, so the same may be sent once more
  }
}

const NOT_RUNNING = {
  code: 'BROWSER_NOT_RUNNING',
  message: 'Chrome is closed, or its DSH Browser Bridge extension is off',
  next: 'Ask the user to open Chrome and check the extension in chrome://extensions. Do not start Chrome with a debugging port.',
};

const OVER = { code: 'CANCELLED', message: 'the plugin was switched off' };

// The request had left, so nobody can say that nothing happened.
const UNKNOWN_OUTCOME = (message) => ({ code: 'UNCERTAIN', message, next: 'Read the tab before you repeat anything: the action may have happened or may still happen.' });

export function createBroker({ pipe, connect = net.connect, backMs = BACK_MS } = {}) {
  let link = null;   // promise of { socket, waiting, versions }
  let closed = false;
  // Nobody came during a whole wait, so Chrome is closed and the next calls do not wait. Going by when
  // a connection was lost is not enough: a stop while no agent asks is noticed by nobody.
  let absent = false;
  let nextId = 0;
  // The Chrome profile each agent works in. A new agent starts in the one that was
  // agreed on last, so one agent's consent never moves another that is at work.
  const profiles = new Map(); // agent -> { profile, told }
  let agreed = null;

  function open() {
    const address = bridgeAddress(pipe);
    const waiting = new Map();
    return new Promise((resolve, reject) => {
      const socket = connect(address);
      socket.unref?.();
      let rest = '';
      const timer = setTimeout(() => { socket.destroy(); reject(new BridgeFailure(NOT_RUNNING)); }, CONNECT_MS);
      // This host ends. Nothing new goes there; what it still has to answer, it answers.
      const lose = () => { if (link === own) link = null; };
      const lost = () => {
        clearTimeout(timer);
        lose();
        for (const entry of waiting.values()) entry.fail(entry.acting ? UNKNOWN_OUTCOME('the connection to Chrome was lost during the action') : { ...NOT_RUNNING, again: true });
        waiting.clear();
        reject(versionOneListens(pipe) ? mismatch('the native host') : new BridgeFailure(NOT_RUNNING));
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
          if (reply.type === 'over') { lose(); continue; }
          const entry = waiting.get(reply.id);
          if (!entry) continue;
          waiting.delete(reply.id);
          entry.done(reply);
        }
      });
      const own = link;
      socket.on('connect', async () => {
        clearTimeout(timer);
        const connection = { socket, waiting, lose };
        try {
          const host = await ask(connection, { op: 'host.info' }, HELLO_MS, READING).catch((error) => { throw error.code === 'UNKNOWN' ? mismatch('the native host') : error; });
          const extension = await ask(connection, { op: 'hello' }, HELLO_MS, READING).catch((error) => { throw error.code === 'UNKNOWN' ? mismatch('the Chrome extension') : error; });
          if (extension.protocol !== PROTOCOL_VERSION) throw mismatch('the Chrome extension');
          agreed ??= extension.profile;
          connection.versions = { host, extension };
          absent = false;
          resolve(connection);
        } catch (error) { reject(error); socket.destroy(); }
      });
    });
  }

  // The notice carries a code, and only that code moves the agent to the other profile.
  // So it cannot agree in the same breath in which it learns of the change.
  function checkProfile({ op, owner, accept }, answering) {
    if (!owner?.id) return null; // the line in DSH and the end of an agent concern no profile
    if (!profiles.has(owner.id)) profiles.set(owner.id, { profile: agreed, told: null });
    const own = profiles.get(owner.id);
    if (own.profile === answering) { own.told = null; return null; }
    if (own.told && own.told.profile === answering && accept === own.told.code) {
      Object.assign(own, { profile: answering, told: null });
      agreed = answering;
      return { accepted: true };
    }
    if (!own.told || own.told.profile !== answering) own.told = { profile: answering, code: randomBytes(3).toString('hex') };
    if (op === 'status') return { code: own.told.code };
    throw otherProfile(own.told.code);
  }

  const otherProfile = (code) => new BridgeFailure({
    code: 'BROWSER_CHANGED',
    message: 'another Chrome profile answers now, with other sign-ins and tabs; nothing was sent to it',
    next: `Ask the user which profile to use. For this one: browser_status {"accept": "${code}"}. For the earlier one the user opens that Chrome profile and closes the other.`,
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

  // Chrome may just be starting the extension again, so nobody there is no answer yet.
  async function connected(signal) {
    for (const until = Date.now() + backMs; ;) {
      if (closed) throw new BridgeFailure(OVER);
      try {
        const live = await connection();
        if (closed) throw new BridgeFailure(OVER);
        return live;
      }
      catch (error) {
        if (error.code !== 'BROWSER_NOT_RUNNING' || absent) throw error;
        if (Date.now() > until) { absent = true; throw error; }
        await sleep(BACK_LOOK_MS);
        if (signal?.aborted) throw new BridgeFailure({ code: 'CANCELLED', message: 'the call was cancelled' });
      }
    }
  }

  // `acting: false` only reads and may be asked again. Everything else may have changed a page.
  function ask({ socket, waiting, lose }, message, timeoutMs, { signal, acting = true } = {}) {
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
          else if (reply.error?.code === 'BROWSER_NOT_RUNNING') {
            // The host says whether the extension had the request. This host ends now.
            const again = !acting || reply.error.data?.unsent === true;
            reject(new BridgeFailure(again ? { ...NOT_RUNNING, again } : UNKNOWN_OUTCOME('Chrome or its extension closed during the action')));
            lose();
          }
          else reject(new BridgeFailure(typeof reply.error === 'object' && reply.error ? reply.error : { code: 'UNKNOWN', message: String(reply.error || 'the browser refused the call') }));
        },
      });
      signal?.addEventListener('abort', abort, { once: true });
      socket.write(JSON.stringify({ v: PROTOCOL_VERSION, id, ...message }) + '\n');
    });
  }

  async function request(message, { signal, acting, deadlineMs = DEFAULT_DEADLINE_MS } = {}) {
    signal?.throwIfAborted();
    if (message.op === 'agent.end') profiles.delete(message.args?.agent);
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_REQUEST) throw new BridgeFailure({ code: 'REQUEST_TOO_LARGE', message: 'this call is larger than 900 KB; nothing was sent', next: 'Send the text in parts.' });
    const { accept, ...question } = message;
    const end = Date.now() + deadlineMs;
    let otherOne = null;
    for (let turn = 1; ; turn += 1) {
      const live = await connected(signal);
      // Only the consent outlives a repeat: a notice is about the profile that answered it.
      otherOne = checkProfile(message, live.versions.extension.profile) || (otherOne?.accepted ? otherOne : null);
      const ms = turn > 1 ? Math.max(end - Date.now(), LEAST_MS) : deadlineMs;
      try {
        const data = await ask(live, { ...question, deadlineMs: ms }, ms + GRACE_MS, { signal, acting });
        return otherOne ? { ...data, otherProfile: otherOne } : data;
      } catch (error) { if (!error.again || turn === MOST_TURNS || Date.now() > end) throw error; }
    }
  }

  const drop = () => { const last = link; link = null; last?.then(({ socket }) => socket.destroy(), () => {}); };

  return {
    request,
    async versions() { return (await connected()).versions; },
    async hostInfo() { return ask(await connected(), { op: 'host.info' }, HELLO_MS, READING); },
    // Lets go of the connection; the next request makes a new one.
    drop,
    close() { closed = true; drop(); },
  };
}

// One question for the installer: "overview" or "extension.reload". The extension
// answers these two across protocol versions, which is what lets a new release find
// out whether agents are at work and bring an old extension up to date. Resolves to
// the reply, or to null when nobody answers.
export function askAcrossVersions(op, pipe) {
  return new Promise((resolve) => {
    const socket = net.connect(bridgeAddress(pipe));
    let text = '';
    const done = (reply) => { clearTimeout(timer); socket.destroy(); resolve(reply); };
    const timer = setTimeout(() => done(null), HELLO_MS);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ v: PROTOCOL_VERSION, id: 'ask', op }) + '\n'));
    socket.on('data', (chunk) => {
      text += chunk;
      if (!text.includes('\n')) return;
      try { done(JSON.parse(text.slice(0, text.indexOf('\n')))); } catch { done(null); }
    });
    socket.on('error', () => done(null));
    socket.on('close', () => done(null));
  });
}
