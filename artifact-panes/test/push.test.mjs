// Long-poll delivery: an open wait carries both commands and liveness, so a
// hidden renderer does not depend on throttled browser timers to be served.
import assert from 'node:assert/strict';
import http from 'node:http';
import { CommandBroker, createBridgeHandler } from '../tools/bridge.js';
import { startClient } from '../tools/client.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A waiting client is live past the heartbeat window and receives a command
// without calling poll().
{
  const broker = new CommandBroker({ heartbeatMs: 30, waitMs: 1000 });
  const sessionId = 'session-wait';
  const cap = broker.bind(sessionId);
  const auth = { sessionId, clientId: cap.clientId, token: cap.token };
  const pending = broker.wait(auth, 'instance-wait', new AbortController().signal);
  await delay(60);
  assert.equal(broker.live(sessionId), true, 'an open wait is live past the heartbeat window');
  const queued = broker.enqueue(sessionId, 'dsh_artifact_open', { path: 'artifacts/wait.html' });
  assert.equal(queued.data.queued, true);
  const command = await pending;
  assert.equal(command.name, 'dsh_artifact_open');
  assert.equal(command.deferred, true);
  assert.equal(broker.live(sessionId), true, 'the delivered command is live while it is handled');
  broker.dispose();
}

// A wait without work returns null after its bounded interval.
{
  const broker = new CommandBroker({ waitMs: 25 });
  const sessionId = 'session-timeout';
  const cap = broker.bind(sessionId);
  const auth = { sessionId, clientId: cap.clientId, token: cap.token };
  assert.equal(await broker.wait(auth, 'instance-timeout', new AbortController().signal), null);
  broker.dispose();
}

// Aborting the request drops liveness immediately and lets a new instance take
// the session over.
{
  const broker = new CommandBroker({ heartbeatMs: 30, waitMs: 1000 });
  const sessionId = 'session-abort';
  const cap = broker.bind(sessionId);
  const auth = { sessionId, clientId: cap.clientId, token: cap.token };
  const controller = new AbortController();
  const pending = broker.wait(auth, 'instance-abort', controller.signal);
  await delay(60);
  assert.equal(broker.live(sessionId), true);
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(broker.live(sessionId), false);
  assert.doesNotThrow(() => broker.heartbeat(auth, 'instance-next'));
  broker.dispose();
}

// The HTTP route supports the long-poll operation end to end.
{
  const broker = new CommandBroker({ waitMs: 2000 });
  const sessionId = 'session-http';
  const cap = broker.bind(sessionId);
  const instance = 'instance-http';
  let handler;
  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${server.address().port}`;
  const origin = `http://${host}`;
  handler = createBridgeHandler(broker, { allowedOrigin: origin, allowedHost: host });
  const request = fetch(`http://${host}/artifact-panes/tools-v1/channel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, authorization: `Bearer ${cap.token}` },
    body: JSON.stringify({ op: 'wait', sessionId, clientId: cap.clientId, instance }),
  });
  await delay(50);
  broker.enqueue(sessionId, 'dsh_artifact_open', { path: 'artifacts/http.html' });
  const response = await request;
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.name, 'dsh_artifact_open');
  await new Promise((resolve) => server.close(resolve));
  broker.dispose();
}

// The client loop uses wait() for both delivery and liveness; it sends no poll
// or heartbeat timer requests.
{
  const sessionId = 'session-client';
  const command = {
    version: 1,
    id: 'cmd-1',
    name: 'dsh_artifact_open',
    args: { path: 'artifacts/x.html', target: { tabId: 'tab-1', documentId: 'doc-1' } },
    sessionId,
    clientId: 'client-1',
    deadline: Date.now() + 5000,
    deferred: true,
  };
  const ops = [];
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let waitCount = 0;
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    ops.push(body.op);
    const reply = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data }) });
    if (body.op === 'wait') {
      waitCount += 1;
      if (waitCount === 1) return reply(command);
      return new Promise((_resolve, reject) => {
        const abort = () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); };
        if (init.signal?.aborted) return abort();
        init.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (body.op === 'receipt') {
      if (body.phase === 'done') resolveDone();
      return reply({ accepted: true });
    }
    if (body.op === 'bye') return reply({ version: 1, detached: true });
    throw new Error('unexpected operation ' + body.op);
  };
  const executed = [];
  const client = startClient({
    sessionId,
    readBootstrap: async () => ({ version: 1, sessionId, clientId: 'client-1', token: 'token' }),
    adapter: {
      execute: async (cmd) => {
        executed.push(cmd.id);
        return { ok: true, effect: 'applied', context: { sessionId, tabId: 'tab-1', documentId: 'doc-1' }, commandId: cmd.id, data: { opened: true } };
      },
    },
    fetch: fakeFetch,
    crypto: { randomUUID: () => 'instance-client' },
  });
  await done;
  await delay(10);
  assert.deepEqual(executed, ['cmd-1']);
  assert.equal(ops.filter((op) => op === 'poll').length, 0);
  assert.equal(ops.filter((op) => op === 'heartbeat').length, 0);
  assert.ok(ops.includes('wait'));
  assert.equal(ops.filter((op) => op === 'receipt').length, 2);
  client.stop();
  await delay(10);
}

console.log('artifact-panes long-poll delivery: OK');
