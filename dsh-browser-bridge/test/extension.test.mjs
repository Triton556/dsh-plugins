import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const listeners = new Map();
const on = name => ({ addListener: listener => listeners.set(name, listener) });
const native = { onMessage: on('message'), onDisconnect: on('disconnect'), postMessage() {} };
const chrome = {
  debugger: { onDetach: on('detach'), attach: async () => {} },
  tabs: { onRemoved: on('removed'), onUpdated: on('updated') },
  runtime: { onStartup: on('startup'), onInstalled: on('installed'), connectNative: () => native },
  alarms: { create() {}, onAlarm: on('alarm') },
};
const context = vm.createContext({ chrome, setTimeout: () => 1, clearTimeout() {}, console });
vm.runInContext(source, context);

test('a lost reply after input was performed never replays the action', async () => {
  let sent = 0;
  context.sendFixtureInput = async () => { sent++; throw new Error('detached while handling command'); };
  await assert.rejects(vm.runInContext('withMutation(12, sendFixtureInput)', context), /may already have run/);
  assert.equal(sent, 1);
  assert.equal(vm.runInContext('attached.has(12)', context), false);
});

test('loading a new page discards only that tab’s previous AX snapshot', () => {
  vm.runInContext('snapshots.set(12, {at: Date.now(), nodes: []}); snapshots.set(13, {at: Date.now(), nodes: []});', context);
  listeners.get('updated')(12, { status: 'loading' });
  assert.throws(() => vm.runInContext('snapshotNode(12, 0)', context), /no fresh ax snapshot/);
  assert.equal(vm.runInContext('snapshots.has(13)', context), true);
});

test('a snapshot interrupted by navigation cannot repopulate the cache', async () => {
  let url = 'https://fixture.invalid/a';
  chrome.tabs.get = async () => ({ status: 'complete', url });
  chrome.debugger.sendCommand = async (_, method) => {
    if (method === 'Accessibility.getFullAXTree') {
      url = 'https://fixture.invalid/b';
      listeners.get('updated')(14, { status: 'loading', url });
      return { nodes: [{ role: { value: 'button' }, name: { value: 'Page A' }, backendDOMNodeId: 21 }] };
    }
    if (method === 'Runtime.evaluate') return { result: { value: url } };
    return {};
  };
  await assert.rejects(vm.runInContext('axSnapshot(14, {})', context), /page changed/i);
  assert.throws(() => vm.runInContext('snapshotNode(14, 0)', context), /no fresh ax snapshot/);

  chrome.debugger.sendCommand = async (_, method) => {
    if (method === 'Accessibility.getFullAXTree') {
      return { nodes: [{ role: { value: 'button' }, name: { value: 'Page B' }, backendDOMNodeId: 42 }] };
    }
    if (method === 'Runtime.evaluate') return { result: { value: url } };
    return {};
  };
  const fresh = await vm.runInContext('axSnapshot(14, {})', context);
  assert.equal(fresh.url, url);
  assert.equal(vm.runInContext('snapshotNode(14, 0).name', context), 'Page B');
});

test('ambiguous tabMatch fails closed instead of selecting the first tab', async () => {
  chrome.tabs.query = async () => [
    { id: 15, title: 'QA Order A', url: 'https://fixture.invalid/a', active: true },
    { id: 16, title: 'QA Order B', url: 'https://fixture.invalid/b' },
  ];
  await assert.rejects(vm.runInContext('pickTab({tabMatch: "QA Order"})', context), /matched 2 tabs.*tabId/i);
  assert.equal(await vm.runInContext('pickTab({tabMatch: "QA Order B"})', context), 16);
  assert.equal(await vm.runInContext('pickTab({tabId: 15, tabMatch: "QA Order"})', context), 15);
});

test('an incomplete wait request does not attach to a tab', async () => {
  let calls = 0;
  chrome.debugger.attach = async () => { calls++; };
  await assert.rejects(vm.runInContext('run("page.wait", {tabId: 17})', context), /selector or text is required/);
  assert.equal(calls, 0);
});

test('wait obeys the same internal-page restriction as other readers', async () => {
  let calls = 0;
  chrome.tabs.get = async () => ({ url: 'chrome://version', status: 'complete' });
  chrome.debugger.attach = async () => { calls++; throw new Error('Unexpected debugger attachment'); };
  await assert.rejects(vm.runInContext('run("page.wait", {tabId: 18, selector: "body"})', context), /internal pages are not drivable/i);
  assert.equal(calls, 0);
});

test('screenshots never activate a loading tab or touch its debugger', async () => {
  let reads = 0;
  chrome.tabs.get = async () => ({ active: false, status: ++reads === 1 ? 'loading' : 'complete', url: 'https://fixture.invalid/a' });
  let attempts = 0;
  chrome.tabs.update = chrome.debugger.attach = async () => { attempts++; };
  await assert.rejects(vm.runInContext('run("page.shot", {tabId: 23})', context), /still loading/i);
  assert.equal(attempts, 0);
});

test('a stalled inactive screenshot has a bounded actionable error and no activation', async () => {
  chrome.tabs.get = async () => ({ active: false, status: 'complete', url: 'https://fixture.invalid/a' });
  let attempts = 0;
  chrome.tabs.update = async () => { attempts++; };
  chrome.debugger.attach = async () => {};
  chrome.debugger.sendCommand = async (target, method) => {
    assert.equal(target.tabId, 24);
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'a', loaderId: 'l', url: 'https://fixture.invalid/a' } } };
    assert.equal(method, 'Page.captureScreenshot');
    return new Promise(() => {});
  };
  const timers = [];
  const previous = context.setTimeout;
  context.setTimeout = (callback, ms) => {
    timers.push(ms);
    if (ms === 2000 || ms === 25000) queueMicrotask(callback);
    return 1;
  };
  try {
    await assert.rejects(vm.runInContext('run("page.shot", {tabId: 24})', context), /select the intended tab in Chrome and retry/i);
    assert.ok(timers.includes(2000));
    assert.equal(attempts, 0);
  } finally { context.setTimeout = previous; }
});

test('screenshot rejects a same-URL reload and preserves the exact tab on focus changes', async () => {
  const fixtureUrl = 'https://fixture.invalid/a';
  let loader = 'before', active = true, navigate = true;
  chrome.tabs.get = async () => ({ active, status: 'complete', url: fixtureUrl });
  chrome.debugger.attach = async () => {};
  chrome.debugger.sendCommand = async (target, method) => {
    assert.equal(target.tabId, 25);
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'a', loaderId: loader, url: fixtureUrl } } };
    assert.equal(method, 'Page.captureScreenshot');
    active = false;
    if (navigate) loader = 'after';
    return { data: 'pixels-of-a' };
  };
  await assert.rejects(vm.runInContext('run("page.shot", {tabId: 25})', context), /page changed/i);
  active = true;
  navigate = false;
  const shot = await vm.runInContext('run("page.shot", {tabId: 25})', context);
  assert.equal(shot.tabId, 25);
  assert.equal(shot.data, 'pixels-of-a');
});

function recordBadges() {
  const calls = [];
  chrome.action = {
    setBadgeText: async (o) => { calls.push(['text', o.tabId, o.text]); },
    setBadgeBackgroundColor: async (o) => { calls.push(['color', o.tabId, o.color]); },
    setTitle: async (o) => { calls.push(['title', o.tabId, o.title]); },
  };
  const last = (kind, tabId) => calls.filter((c) => c[0] === kind && c[1] === tabId).at(-1)?.[2];
  return { calls, last };
}

test('attaching marks the tab with an orange AI badge; idle detach clears it', async () => {
  const badge = recordBadges();
  chrome.debugger.attach = async () => {};
  chrome.debugger.detach = async () => {};
  await vm.runInContext('attach(31)', context);
  assert.equal(badge.last('text', 31), 'AI');
  assert.equal(badge.last('color', 31), '#F97316');
  assert.equal(badge.last('title', 31), 'DeepSeek Harness controls this tab');
  await vm.runInContext('detach(31)', context);
  assert.equal(badge.last('text', 31), '');
});

test('Chrome-side detach (infobar Cancel) clears the badge', async () => {
  const badge = recordBadges();
  chrome.debugger.attach = async () => {};
  await vm.runInContext('attach(32)', context);
  listeners.get('detach')({ tabId: 32 });
  assert.equal(badge.last('text', 32), '');
  assert.equal(vm.runInContext('attached.has(32)', context), false);
});

test('claim shows a grey badge, release clears it, ping and tabs.list expose state', async () => {
  const badge = recordBadges();
  chrome.tabs.get = async (id) => ({ id, title: 'Fixture ' + id, url: 'https://fixture.invalid/' + id, status: 'complete' });
  chrome.tabs.query = async () => [{ id: 33, title: 'Fixture 33', url: 'https://fixture.invalid/33', active: true }];
  chrome.debugger.detach = async () => {};
  await vm.runInContext('run("tabs.claim", {tabId: 33})', context);
  assert.equal(badge.last('text', 33), 'AI');
  assert.equal(badge.last('color', 33), '#6B7280');
  const ping = await vm.runInContext('run("ping", {})', context);
  const entry = ping.tabs.find((t) => t.id === 33);
  assert.equal(entry.title, 'Fixture 33');
  assert.equal(entry.claimed, true);
  assert.equal(entry.attached, false);
  const list = await vm.runInContext('run("tabs.list", {})', context);
  assert.equal(list.tabs[0].claimed, true);
  assert.equal(list.tabs[0].attached, false);
  await vm.runInContext('run("tabs.release", {tabId: 33})', context);
  assert.equal(badge.last('text', 33), '');
  const after = await vm.runInContext('run("ping", {})', context);
  assert.equal(after.tabs.some((t) => t.id === 33), false);
});

test('a missing or throwing action API never fails a command', async () => {
  chrome.action = { setBadgeText() { throw new Error('No tab with id'); }, setBadgeBackgroundColor: async () => { throw new Error('x'); }, setTitle() {} };
  chrome.debugger.attach = async () => {};
  await vm.runInContext('attach(34)', context);
  delete chrome.action;
  await vm.runInContext('detach(34)', context);
  assert.equal(vm.runInContext('attached.has(34)', context), false);
});
