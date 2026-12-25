// Opening an artifact: it never fails because the user is busy elsewhere, a slow
// page is reported as open and still loading, and a request that waited for a
// hidden chat leaves an outcome the caller can read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandBroker } from '../tools/bridge.js';
import { createPanelAdapter } from '../tools/client.js';
import { errorResult, result } from '../tools/contracts.js';

function panel({ focusSafe, appearsAfter = 0, readyAfter = 0, problems = async () => ({ data: {} }) }) {
  const session = 's1';
  const tabs = [];
  const focused = [];
  const frames = { frames: new Map(), execute: problems };
  const sidebar = {
    active: () => tabs[0],
    focus: (id) => focused.push(id),
    openResource: (address) => {
      setTimeout(() => tabs.push({ id: 't1', safeKind: 'artifact', path: 'artifacts/a.html', active: true }), appearsAfter);
      if (readyAfter !== null) setTimeout(() => frames.frames.set('t1', { sessionId: session, tabId: 't1', documentId: 'd1', path: 'artifacts/a.html', ready: true }), appearsAfter + readyAfter);
      assert.match(address, /artifacts\/a\.html$/);
    },
  };
  const adapter = createPanelAdapter({ sidebar, frames, mountedSession: () => session, readTabs: async () => tabs, focusSafe: () => focusSafe });
  const open = (args = {}, ms = 5000) => adapter.execute({ id: 'c1', name: 'dsh_artifact_open', sessionId: session, deadline: Date.now() + ms, args: { path: 'artifacts/a.html', ...args } });
  return { open, focused };
}

test('focus is a wish: the artifact opens either way', async () => {
  const busy = panel({ focusSafe: false });
  const one = await busy.open({ focus: true });
  assert.deepEqual([one.ok, one.effect, one.data.opened, one.data.focused], [true, 'applied', true, false]);
  assert.deepEqual(busy.focused, []);
  const free = panel({ focusSafe: true });
  assert.equal((await free.open({ focus: true })).data.focused, true);
  assert.deepEqual(free.focused, ['t1']);
  assert.equal((await panel({ focusSafe: true }).open()).data.focused, undefined, 'nobody asked for it');
});

test('a tab that appears with the next render is found', async () => {
  const value = await panel({ focusSafe: false, appearsAfter: 200 }).open();
  assert.deepEqual([value.ok, value.context.tabId, value.context.documentId], [true, 't1', 'd1']);
});

test('a page that still loads is open, not unknown', async () => {
  const value = await panel({ focusSafe: false, readyAfter: null }).open({}, 1600);
  assert.deepEqual([value.ok, value.effect, value.data.opened, value.data.ready], [true, 'applied', true, false]);
  assert.equal(value.context.tabId, 't1');
  const more = await panel({ focusSafe: false, readyAfter: null }).open({ hash: '#four', reload: false }, 1600);
  assert.deepEqual(more.data.notDone, ['hash'], 'what was left out is named');
});

test('errors of the page come with the answer, and a page that hangs does not hold it', async () => {
  const asked = [];
  const value = await panel({ focusSafe: false, problems: async (cmd) => { asked.push([cmd.name, cmd.args.target.documentId]); return { data: { problems: ['script: x is not defined: line 4'] } }; } }).open();
  assert.deepEqual([value.data.problems, asked], [['script: x is not defined: line 4'], [['problems', 'd1']]]);
  const silent = await panel({ focusSafe: false, problems: async () => { throw new Error('Iframe receipt deadline exceeded'); } }).open();
  assert.deepEqual([silent.ok, silent.data.ready, silent.data.problems], [true, true, undefined]);
});

test('the outcome of a request that waited for a hidden chat is kept ten minutes', async () => {
  let time = 1000;
  const broker = new CommandBroker({ now: () => time, waitMs: 10 });
  const { sessionId, clientId, token } = broker.bind('s1');
  const auth = { sessionId, clientId, token };
  const run = async (path, answer) => {
    const queued = broker.enqueue('s1', 'dsh_artifact_open', { path });
    const command = await broker.wait(auth, 'page');
    broker.receipt(auth, 'page', command.id, 'start');
    broker.receipt(auth, 'page', command.id, 'done', answer(command));
    return queued.commandId;
  };
  const good = await run('artifacts/a.html', (command) => result({ sessionId: 's1', tabId: 't1', path: command.args.path }, 'applied', { opened: true }, null, command.id));
  const bad = await run('artifacts/b.html', (command) => errorResult({ code: 'TARGET_OUT_OF_SCOPE', message: 'Current tab is not an artifact' }, { sessionId: 's1' }, command.id));
  time += 60000;
  assert.deepEqual(broker.recent('s1').map(({ commandId, path, status, error, secondsAgo }) => [commandId, path, status, error?.code, secondsAgo]), [
    [good, 'artifacts/a.html', 'applied', undefined, 60], [bad, 'artifacts/b.html', 'failed', 'TARGET_OUT_OF_SCOPE', 60],
  ]);
  assert.deepEqual(broker.recent('other'), []);
  time += 600000;
  assert.deepEqual(broker.recent('s1'), []);
  broker.dispose();
});

test('the generated browser files match their sources', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const files = ['client.js', 'tools/client-bundle.js', 'tools/iframe-dispatcher.js', 'tools/tool-schemas.json', 'tools/manifest.json'].map((file) => new URL(`../${file}`, import.meta.url));
  const before = files.map((file) => readFileSync(file, 'utf8'));
  execFileSync(process.execPath, [new URL('../tools/build.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')]);
  assert.deepEqual(files.map((file) => readFileSync(file, 'utf8') === before[files.indexOf(file)]), files.map(() => true), 'run: node tools/build.mjs');
});
