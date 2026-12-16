import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { pingBridge, normalizeStatus, createStatusReader } from '../plugin/status.mjs';
import { apply, STATUS_PATH } from '../plugin/index.js';

function fakeSocket(onWrite) {
  const socket = new EventEmitter();
  socket.setEncoding = () => {};
  socket.destroy = () => { socket.destroyed = true; };
  socket.write = (line) => onWrite(socket, JSON.parse(line));
  queueMicrotask(() => socket.emit('connect'));
  return socket;
}

test('ping over the pipe returns the reply with the matching id, even fragmented', async () => {
  const connect = () => fakeSocket((socket, request) => {
    assert.equal(request.cmd, 'ping');
    const reply = JSON.stringify({ id: request.id, ok: true, data: { rev: 'm1.2', tabs: [{ id: 7, title: 'Почта', attached: true, claimed: true }] } }) + '\n';
    socket.emit('data', reply.slice(0, 5));
    socket.emit('data', reply.slice(5));
  });
  const reply = await pingBridge({ connect, timeoutMs: 500 });
  assert.deepEqual(normalizeStatus(reply), { state: 'connected', rev: 'm1.2', tabs: [{ id: 7, title: 'Почта', attached: true, claimed: true }] });
});

test('no listening host is reported as missing, other failures as error', async () => {
  const connect = () => {
    const socket = new EventEmitter();
    socket.setEncoding = () => {};
    socket.destroy = () => {};
    queueMicrotask(() => socket.emit('error', Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })));
    return socket;
  };
  const error = await pingBridge({ connect, timeoutMs: 500 }).catch((e) => e);
  assert.equal(normalizeStatus(null, error).state, 'missing');
  assert.equal(normalizeStatus(null, new Error('boom')).state, 'error');
  assert.equal(normalizeStatus({ ok: false, error: 'extension channel closed' }).state, 'error');
});

test('a silent host times out instead of hanging the status route', async () => {
  const connect = () => fakeSocket(() => {});
  const error = await pingBridge({ connect, timeoutMs: 30 }).catch((e) => e);
  assert.equal(error.code, 'ETIMEDOUT');
});

test('an older extension ping without tabs still yields ids', () => {
  const status = normalizeStatus({ ok: true, data: { attached: [3], claimed: [3, 4] } });
  assert.deepEqual(status.tabs, [
    { id: 3, title: '', attached: true, claimed: true },
    { id: 4, title: '', attached: false, claimed: true },
  ]);
});

test('concurrent readers share one ping and the cache expires', async () => {
  let pings = 0;
  let clock = 0;
  const read = createStatusReader({ ping: async () => { pings++; return { ok: true, data: { tabs: [] } }; }, ttlMs: 1000, now: () => clock });
  await Promise.all([read(), read(), read()]);
  assert.equal(pings, 1);
  clock = 500; await read();
  assert.equal(pings, 1);
  clock = 1500; await read();
  assert.equal(pings, 2);
});

test('the plugin registers a GET-only status route on the web server when present', async () => {
  const routes = [];
  const effects = [];
  const ctx = {
    inject(names, fn) {
      if (names[0] !== 'webServer') return;
      fn({ get: () => ({ register: (route) => { routes.push(route); return () => {}; } }), effect: (f) => effects.push(f()) });
    },
  };
  apply(ctx);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, STATUS_PATH);
  assert.equal(routes[0].kind, 'exact');
  const res = { code: 0, body: '', writeHead(code) { this.code = code; }, end(body) { this.body = body; } };
  await routes[0].handler({ method: 'POST' }, res);
  assert.equal(res.code, 405);
});

test('the client module registers one composer dock entry under the package id', () => {
  const source = readFileSync(new URL('../plugin/client.js', import.meta.url), 'utf8');
  let loaded;
  const window = { __ModuleLoader__: { load: (mod) => { loaded = mod; } } };
  vm.runInNewContext(source, { window });
  assert.equal(loaded.id, 'dsh-browser-bridge');
  const plugin = loaded.factory(() => ({ createElement: () => null, useState: () => [null, () => {}], useEffect: () => {} }));
  const registered = [];
  plugin.apply({
    get: () => undefined,
    effect: () => {},
    slots: { inject: (owner, fn) => { assert.equal(owner, 'conversation.composer.dock'); fn(); }, register: (opts, component) => { registered.push([opts, component]); return () => {}; } },
  });
  assert.equal(registered.length, 1);
  assert.equal(registered[0][0].name, 'conversation.composer.dock');
  assert.equal(registered[0][0].id, 'dsh-browser-bridge-status');
});
