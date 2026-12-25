#!/usr/bin/env node
// Native messaging host of the DSH Browser Bridge, for Windows and macOS.
//
// Chrome starts one per profile that has the extension. It listens on a local
// pipe (or socket) and passes requests from DSH to the extension and answers
// back. A client keeps its connection and may have many requests in flight.
//
// The listening address itself decides which host serves: the system gives it to
// one process and frees it when that process ends, so no lock file can go stale.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { bridgeAddress, channelAddress } from '../plugin/pipe.mjs';

const MAX_REQUEST = 900 * 1024;            // Chrome limits a message to the extension to 1 MB
const MAX_FRAME = 32 * 1024 * 1024;
const FIRST_LINE_MS = 5000;                // a silent client must not stay forever
const RETRY_MS = 2000;
const WAITING_SEEN_MS = 10000;
const LOG_LIMIT = 1024 * 1024;

const VERSION = JSON.parse(fs.readFileSync(new URL('../plugin/package.json', import.meta.url), 'utf8')).version;

// The log answers "what was called and how did it end". Addresses, element names,
// values and page text never go there.
export function createLog(file, limit = LOG_LIMIT) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* first run */ }
  return (event, fields = {}) => {
    try {
      const line = JSON.stringify({ time: new Date().toISOString(), event, ...fields }) + '\n';
      if (size + line.length > limit) { fs.rmSync(file + '.old', { force: true }); fs.renameSync(file, file + '.old'); size = 0; }
      fs.appendFileSync(file, line);
      size += line.length;
    } catch { /* a full disk must not stop the bridge */ }
  };
}

// The reasons Chrome gives are fixed sentences, but a log that people pass on takes only plain words.
const safeWords = (value) => (typeof value === 'string' ? value.replace(/[^\w .,'-]/g, '').slice(0, 100) : undefined);
const safeName = (value) => (typeof value === 'string' && /^[\w.-]{1,40}$/.test(value) ? value : 'invalid');

// Chrome frames: four bytes of length, then JSON. Chunks are joined once per
// frame; joining on every chunk made a large screenshot block all clients.
export function frameReader(onFrame, onBroken) {
  let chunks = [];
  let have = 0;
  let need = null;
  const take = (length) => {
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, have);
    chunks = all.length > length ? [all.subarray(length)] : [];
    have = all.length - length;
    return all.subarray(0, length);
  };
  return (chunk) => {
    chunks.push(chunk);
    have += chunk.length;
    for (;;) {
      if (need === null) {
        if (have < 4) return;
        need = take(4).readUInt32LE(0);
        if (need === 0 || need > MAX_FRAME) { onBroken(need); return; }
      }
      if (have < need) return;
      const body = take(need);
      need = null;
      onFrame(body);
    }
  };
}

export function startHost({ address, log = () => {}, stdin, stdout, firstLineMs = FIRST_LINE_MS, retryMs = RETRY_MS, platform = process.platform }) {
  const clients = new Set();
  const waiting = new Map();   // our id -> { client, id, op, tabId, started }
  const otherHosts = new Map(); // pid of a host that waits for our place -> last seen
  // The extension outlives this process. Its answer to a request of the previous
  // host must not match one of ours, so the ids carry a mark of this process.
  const mark = randomBytes(4).toString('hex');
  let nextId = 0;
  let server = null;
  let retry = null;
  let over = false;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });

  const toExtension = (message) => {
    if (over) return;
    const body = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    stdout.write(Buffer.concat([head, body]));
  };

  // The user reads where a comment waits, so the extension has to know whether DSH reaches it
  // or another Chrome profile.
  let told;
  const tellPlace = (serving) => { if (serving !== told) toExtension({ type: 'place', serving: told = serving }); };

  const answer = (client, reply) => { if (!client.socket.destroyed) client.socket.write(JSON.stringify(reply) + '\n'); };
  const refuse = (client, id, code, message, next) => answer(client, { id: id ?? null, ok: false, error: { code, message, ...(next ? { next } : {}) } });

  const idIn = (line) => (/^.{0,40}"id":"([\w-]{1,60})"/.exec(line) || [])[1];

  function onRequest(client, line) {
    if (Buffer.byteLength(line) > MAX_REQUEST) { refuse(client, idIn(line), 'REQUEST_TOO_LARGE', 'the request is larger than 900 KB'); return; }
    let message;
    try { message = JSON.parse(line); } catch { refuse(client, null, 'INVALID_REQUEST', 'the request is not JSON'); return; }
    if (!message || typeof message !== 'object' || typeof message.id !== 'string' || !message.id) { refuse(client, null, 'INVALID_REQUEST', 'the request has no id'); return; }
    const op = message.op || message.cmd;
    if (op === 'host.info') {
      const now = Date.now();
      for (const [pid, seen] of otherHosts) if (now - seen > WAITING_SEEN_MS) otherHosts.delete(pid);
      answer(client, { id: message.id, ok: true, data: { version: VERSION, node: process.version, pid: process.pid, waitingHosts: otherHosts.size } });
      return;
    }
    if (op === 'host.waiting') { otherHosts.set(message.pid, Date.now()); answer(client, { id: message.id, ok: true }); return; }
    if (op === 'cancel') {
      for (const [ours, entry] of waiting) if (entry.client === client && entry.id === message.id) toExtension({ op: 'cancel', id: ours });
      return;
    }
    // It has certainly not reached the extension, so whoever asked may ask once more.
    if (over) { answer(client, { id: message.id, ok: false, error: { code: 'BROWSER_NOT_RUNNING', message: 'Chrome closed the extension', data: { unsent: true } } }); return; }
    // Every request gets an id of our own, so a late answer can never reach a
    // later request that reused the client's id.
    const ours = `${mark}-${++nextId}`;
    const tabId = Number.isInteger(message.tabId) ? message.tabId : undefined;
    waiting.set(ours, { client, id: message.id, op: safeName(op), tabId, started: Date.now() });
    log('request', { id: ours, op: safeName(op), tabId, size: line.length });
    toExtension({ ...message, id: ours });
  }

  function onAnswer(body) {
    let message;
    try { message = JSON.parse(body.toString('utf8')); } catch { log('invalid answer', { size: body.length }); return; }
    // "fresh": Chrome had stopped the worker of the extension. Otherwise only the connection had ended.
    if (message?.id === 'hello') { log('extension', { version: safeName(message.data?.version), fresh: message.data?.fresh === true, ended: safeWords(message.data?.ended) }); return; }
    const entry = message && waiting.get(message.id);
    if (!entry) { if (message && message.id !== 'keepalive') log('late answer', { id: safeName(message && message.id) }); return; }
    waiting.delete(message.id);
    const code = message.ok ? 'OK' : safeName((message.error && message.error.code) || message.code);
    log('answer', { id: message.id, op: entry.op, tabId: entry.tabId, size: body.length, code, ms: Date.now() - entry.started });
    answer(entry.client, { ...message, id: entry.id });
  }

  function onClient(socket) {
    const client = { socket, rest: '' };
    clients.add(client);
    socket.setEncoding('utf8');
    const silent = setTimeout(() => { log('silent client'); socket.destroy(); }, firstLineMs);
    socket.on('error', () => {});
    socket.on('data', (text) => {
      client.rest += text;
      let end;
      while ((end = client.rest.indexOf('\n')) >= 0) {
        clearTimeout(silent);
        const line = client.rest.slice(0, end).trim();
        client.rest = client.rest.slice(end + 1);
        if (line) onRequest(client, line);
      }
      if (client.rest.length > MAX_REQUEST) {
        refuse(client, null, 'REQUEST_TOO_LARGE', 'the request is larger than 900 KB');
        client.rest = '';
        socket.end();
      }
    });
    socket.on('close', () => {
      clearTimeout(silent);
      clients.delete(client);
      for (const [ours, entry] of waiting) {
        if (entry.client !== client) continue;
        waiting.delete(ours);
        toExtension({ op: 'cancel', id: ours });
      }
    });
  }

  // Tells the serving host that a second profile is here, and finds out whether a
  // socket file is only left over from a host that died.
  function knock() {
    return new Promise((resolve) => {
      const socket = net.connect(address);
      const done = (alive) => { clearTimeout(timer); socket.destroy(); resolve(alive); };
      const timer = setTimeout(() => done(true), 1000);
      socket.on('connect', () => socket.write(JSON.stringify({ id: 'knock', op: 'host.waiting', pid: process.pid }) + '\n'));
      socket.on('data', () => done(true));
      socket.on('error', (error) => done(error.code !== 'ECONNREFUSED' && error.code !== 'ENOENT'));
    });
  }

  function listen() {
    if (over) return;
    if (platform !== 'win32') {
      fs.mkdirSync(path.dirname(address), { recursive: true, mode: 0o700 });
      fs.chmodSync(path.dirname(address), 0o700);
    }
    const candidate = net.createServer(onClient);
    candidate.once('error', async (error) => {
      const alive = error.code === 'EADDRINUSE' ? await knock() : true;
      if (over) return;
      if (!alive && platform !== 'win32') { fs.rmSync(address, { force: true }); listen(); return; }
      log('waiting', { code: safeName(error.code) });
      if (error.code === 'EADDRINUSE') tellPlace(false);
      retry = setTimeout(listen, retryMs);
    });
    candidate.listen(address, () => {
      if (over) { candidate.close(); return; }
      server = candidate;
      server.on('error', () => {});
      if (platform !== 'win32') { fs.chmodSync(address, 0o600); guardSocket(fs.statSync(address).ino); }
      log('listening', { pid: process.pid });
      tellPlace(true);
    });
  }

  // Two hosts that start together after a crash can both take the leftover socket
  // file for dead, and one then removes the file of the other. The file tells whose
  // socket clients reach.
  function guardSocket(own) {
    const guard = setInterval(() => {
      if (over) { clearInterval(guard); return; }
      let now = null;
      try { now = fs.statSync(address).ino; } catch { /* gone */ }
      if (now === own) return;
      clearInterval(guard);
      log('socket lost');
      const last = server;
      server = null;
      last.close(() => {});
      retry = setTimeout(listen, retryMs);
    }, 5000);
    guard.unref();
  }

  function stop(reason) {
    if (over) return;
    over = true;
    clearTimeout(retry);
    log('stop', { reason });
    for (const entry of waiting.values()) refuse(entry.client, entry.id, 'BROWSER_NOT_RUNNING', 'Chrome closed the extension while it was working', 'Read the tab before you repeat an action.');
    waiting.clear();
    // The clients hear of it and send nothing more here. What was on its way already is answered as
    // never sent on, so they stay connected for a moment.
    for (const client of clients) answer(client, { type: 'over' });
    if (server) server.close(); // removes our own socket file as well
    setTimeout(() => { for (const client of clients) client.socket.destroy(); finish(reason); }, 200);
  }

  stdin.on('data', frameReader(onAnswer, (size) => { log('broken frame', { size }); stop('broken frame'); }));
  stdin.on('end', () => stop('extension closed'));
  stdin.on('error', (error) => stop(`input failed: ${safeName(error.code)}`));
  stdout.on('error', (error) => stop(`output failed: ${safeName(error.code)}`));
  log('start', { pid: process.pid, version: VERSION });
  listen();
  return { finished, stop, listening: () => Boolean(server) };
}

export function parseArguments(argv) {
  const options = { channel: 'default' };
  for (const argument of argv) {
    const [, name, value] = /^--(channel|pipe|log)=(.+)$/.exec(argument) || [];
    if (name) options[name] = value; // everything else comes from Chrome itself
  }
  return options;
}

export const logFile = (channel) => path.join(os.tmpdir(), channel === 'dev' ? 'dsh-bridge-dev.log' : 'dsh-bridge.log');

// Version 1 wrote addresses and typed text into its log. Nobody should send that
// file along because it lies next to the new one.
function forgetOldLog() {
  for (const name of ['dsh-browser-bridge.log', 'dsh-browser-bridge.log.old']) {
    try { fs.rmSync(path.join(os.tmpdir(), name), { force: true }); } catch { /* somebody has it open; the next start tries again */ }
  }
}

export async function main(argv = process.argv.slice(2)) {
  const { channel, pipe, log } = parseArguments(argv);
  // Chrome hands its environment on to the host. Only the dev channel listens to it.
  const wanted = pipe || (channel === 'dev' ? process.env.DSH_BRIDGE_TEST_PIPE : '');
  const address = wanted ? bridgeAddress(wanted) : channelAddress(channel);
  const file = log || logFile(channel);
  forgetOldLog();
  await startHost({ address, log: createLog(file), stdin: process.stdin, stdout: process.stdout }).finished;
  process.exit(0);
}
