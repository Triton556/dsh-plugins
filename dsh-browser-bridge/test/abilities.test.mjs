// The clipboard and the abilities with a made-up Chrome: whose doing something was, what is
// let go when an agent leaves, and what happens when Chrome fails. The way through a real
// page is covered by test/program-e2e.mjs.

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const event = () => { const all = []; return { addListener: (fn) => all.push(fn), fire: (...given) => { for (const fn of all) fn(...given); } }; };

const TAB = 7;
const sent = [];              // commands of the debugger, attach and detach
const files = new Map();      // the list of downloads of Chrome
let answers = {};             // method -> (params) => answer or error
let front = true;             // whether the user looks at the tab
let films = () => ({});       // what the hidden page answers
const hidden = { open: false, closed: 0 };

globalThis.chrome = {
  runtime: { id: 'x', getManifest: () => ({ name: 'Bridge', version: '0' }), onMessage: event(), onConnect: event(), sendMessage: async ({ film }) => films(film) },
  storage: { session: { get: async () => ({}), set: async () => {} }, local: { get: async () => ({}), set: async () => {} } },
  action: { onClicked: event() },
  scripting: { executeScript: async () => [] },
  tabs: { get: async (id) => ({ id, url: 'https://shop.example/', title: 'Shop', status: 'complete', active: front, windowId: 1 }), query: async () => [{ id: TAB }], onRemoved: event(), ungroup: async () => {} },
  windows: { get: async () => ({ focused: true }) },
  offscreen: { hasDocument: async () => hidden.open, createDocument: async () => { hidden.open = true; }, closeDocument: async () => { hidden.open = false; hidden.closed += 1; } },
  downloads: { onCreated: event(), search: async ({ id }) => [files.get(id)].filter(Boolean), download: async ({ url }) => { if (!/^https/.test(url)) throw new Error('Invalid URL'); return give('direct.csv', { page: false }); }, cancel: async () => {} },
  debugger: {
    onDetach: event(), onEvent: event(),
    attach: async () => { sent.push('attach'); }, detach: async () => { sent.push('detach'); },
    sendCommand: async (_, method, params) => { sent.push(method); if (answers[method]) return answers[method](params); return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main', url: 'https://shop.example/' } } } : {}; },
  },
};
const cdp = (method, params = {}) => chrome.debugger.onEvent.fire({ tabId: TAB }, method, params);

const { configureDebugger, current, letGo, listenToChrome, withSession } = await import('../extension/src/debugger.js');
const { abilitySession } = await import('../extension/src/abilities/index.js');
const { commands, execute } = await import('../extension/src/commands.js');
const { received } = await import('../extension/src/clipboard.js');
const { actionEnds, actionStarts } = await import('../extension/src/new-tabs.js');
const owners = await import('../extension/src/owners.js');
const { cleanAddress, withoutSecrets } = await import('../extension/src/abilities/log.js');
const { settled } = await import('../extension/src/settle.js');
const { createProgramRunner } = await import('../plugin/program/run.mjs');
configureDebugger({ onSessionStart: abilitySession });
listenToChrome();

const eva = { id: 'eva', name: 'Eva' };
let serial = 0;
const ask = (op, args = {}, more = {}) => execute({ id: `r${serial += 1}`, op, tabId: TAB, args, owner: eva, policy: {}, deadlineMs: 60000, ...more });
const refusal = async (promise) => { try { await promise; } catch (error) { return error; } return assert.fail('it was not refused'); };
// A step counts for some seconds after its end; this lets them pass.
const { now } = Date;
let ahead = 0;
Date.now = () => now() + ahead;
const later = () => { ahead += 7000; };
// A file as Chrome tells of it: once in its list, once in the session of the tab.
function give(name, { page = true, state = 'complete' } = {}) {
  const id = files.size + 1; const url = `https://shop.example/${name}`;
  files.set(id, { id, url, finalUrl: url, state, filename: `C:\\Downloads\\${name}`, fileSize: 8, bytesReceived: 4, totalBytes: 8 });
  chrome.downloads.onCreated.fire(files.get(id));
  if (page) cdp('Page.downloadWillBegin', { url, suggestedFilename: name });
  return id;
}

// Otherwise their timers would keep this process for minutes.
after(async () => { await commands['agent.end']({ args: { agent: 'eva' } }); await letGo(TAB); });
beforeEach(async () => { later(); await letGo(TAB); await ask('claim'); sent.length = 0; answers = {}; front = true; films = () => ({}); });

test('clipboard: a click belongs to the agent while it acts, and to the user when they are there alone', async () => {
  await withSession(TAB, async () => {
    actionStarts(TAB);
    assert.deepEqual(await received(TAB, { text: 'of the agent' }), { say: 'kept' });
    assert.deepEqual(await received(TAB, { read: true }), { say: 'text', text: 'of the agent' });
    actionEnds(TAB);
    assert.deepEqual(await received(TAB, { text: 'a moment later' }), { say: 'kept' });
    later();
    assert.deepEqual(await received(TAB, { text: 'of the user' }), { say: 'native' });
    // On a busy computer a click arrives late. Nobody can have clicked in a tab behind.
    front = false;
    assert.deepEqual(await received(TAB, { text: 'late' }), { say: 'kept' });
    actionStarts(TAB); actionEnds(TAB);
    await owners.release(TAB, eva);
    assert.deepEqual(await received(TAB, { text: 'of a click before the release' }), { say: 'refused' });
    later();
    assert.deepEqual(await received(TAB, { read: true }), { say: 'native' });
  });
});

test('the end of control: what the tab kept goes at once, the session with the last call', async () => {
  let finish;
  const reading = withSession(TAB, (tab) => { tab.keep.add('phone'); tab.recording = {}; return new Promise((done) => { finish = done; }); });
  await sleep(20);
  await ask('release');
  assert.deepEqual([current(TAB).keep.size, current(TAB).recording, sent.includes('detach')], [0, null, false]);
  finish(); await reading; await sleep(0);
  assert.deepEqual([current(TAB), sent.at(-1)], [null, 'detach']);
  // The same when the chat is closed during a step.
  await ask('claim');
  const step = withSession(TAB, (tab) => { tab.keep.add('video'); return new Promise((done) => { finish = done; }); });
  await sleep(20);
  await commands['agent.end']({ args: { agent: 'eva' } });
  assert.ok(current(TAB));
  finish(); await step; await sleep(0);
  assert.equal(current(TAB), null);
});

test('downloads: what the user fetches in a tab they lent is not taken', async () => {
  await withSession(TAB, () => {});
  give('my-salary.pdf');
  assert.match((await refusal(ask('download'))).message, /no step of yours has begun a file/);
  // A click still waits for its file. What comes now may be that one, or one of the user.
  later();
  current(TAB).owed.push({ name: 'March', at: Date.now() });
  give('march.csv');
  const { file } = await ask('download');
  assert.deepEqual([file.name, file.stays], ['march.csv', true]);
});

test('downloads: an address has a known outcome, whatever comes of it', async () => {
  const kept = chrome.downloads.download;
  try {
    chrome.downloads.download = async () => { throw new Error('Invalid URL'); };
    const no = await refusal(ask('download', { url: 'https://shop.example/x' }));
    assert.deepEqual([no.code, no.data.settled, no.data.clicked], ['DOWNLOAD_FAILED', true, false]);
    chrome.downloads.download = async () => give('big.zip', { page: false, state: 'in_progress' });
    assert.equal((await refusal(ask('download', { url: 'https://shop.example/big.zip', timeoutMs: 200 }))).code, 'DOWNLOAD_RUNNING');
    setTimeout(() => { files.get(files.size).state = 'complete'; }, 100);
    assert.equal((await ask('download')).file.name, 'big.zip');
  } finally { chrome.downloads.download = kept; }
});

test('a file that may be of the user is copied and left where it is', async () => {
  for (const stays of [false, true]) {
    const asked = [];
    const broker = { request: async ({ op }) => { asked.push(op); return op === 'download' ? { file: { id: 3, path: 'x', name: 'march.csv', called: 'march.csv', size: 8, stays }, after: {} } : {}; } };
    const programs = await createProgramRunner({ broker, policy: {}, ownerOf: () => eva, deadlineFor: () => 1000, keepFile: { check: async (name) => ({ name }), copy: async ({ name }) => ({ name, path: name }) } });
    try { assert.match((await programs.run({ code: 'await browser.tab(7).download(undefined, { to: "in/april.csv" })' }, {})).text, /in\/april\.csv: the page calls this file "march\.csv"/); } finally { programs.close(); }
    assert.deepEqual(asked, stays ? ['download'] : ['download', 'download.moved']);
  }
});

const picture = () => cdp('Page.screencastFrame', { data: 'abcd', metadata: { deviceWidth: 100, deviceHeight: 100 }, sessionId: 1 });
async function filmed() { await ask('record', { on: true }); picture(); await sleep(10); }

test('video: a film that fails, is forgotten or loses its agent leaves nothing behind', async () => {
  const asked = [];
  films = ({ op }) => { asked.push(op); return op === 'make' ? { error: 'no encoder' } : {}; };
  await filmed();
  const no = await refusal(ask('record', { on: false }));
  assert.deepEqual([no.code, asked, hidden.open], ['VIDEO_FAILED', ['add', 'make', 'drop'], false]);
  films = ({ op }) => (op === 'make' ? { duration: 1000, size: 9, width: 2, height: 2 } : op === 'part' ? { data: '', next: 5 } : {});
  await filmed();
  const { film } = await ask('record', { on: false });
  await ask('record.part', { film });
  assert.equal((await ask('record', { on: false })).film, film, 'a program that was stopped can ask again');
  await commands['agent.end']({ args: { agent: 'eva' } });
  assert.deepEqual([hidden.open, (await refusal(ask('record.part', { film }))).code], [false, 'INVALID_ARGUMENT']);
});

test('video: a recording that did not start is none', async () => {
  answers['Page.startScreencast'] = () => { throw new Error('no'); };
  assert.equal((await refusal(ask('record', { on: true }))).code, 'VIDEO_FAILED');
  assert.deepEqual([current(TAB).recording, current(TAB).keep.size], [null, 0]);
  answers = {};
  assert.equal((await ask('record', { on: true })).recording, true);
});

test('video: a page that only passes through a closed site is not in the film', async () => {
  const policy = { blockedSites: ['mybank.example'] };
  const got = [];
  films = (film) => { if (film.op === 'add') got.push(...film.pictures.map((one) => one.data)); return film.op === 'make' ? { duration: 1, size: 1, width: 2, height: 2 } : {}; };
  await ask('record', { on: true }, { policy });
  const shows = (data) => cdp('Page.screencastFrame', { data, metadata: {}, sessionId: 1 });
  shows('before'); await sleep(100);
  cdp('Page.frameNavigated', { frame: { id: 'main', url: 'https://mybank.example/' } }); shows('bank');
  cdp('Page.frameNavigated', { frame: { id: 'main', url: 'https://shop.example/' } }); shows('still the bank'); const then = Date.now(); await sleep(600);
  assert.ok(sent.filter((method) => method === 'Page.startScreencast').length > 1, 'a page that stands still is asked for a picture');
  // From a busy computer a picture comes much later than the news that its page has gone.
  cdp('Page.screencastFrame', { data: 'the bank, late', metadata: { timestamp: then / 1000 }, sessionId: 1 });
  shows('after'); await sleep(20);
  const { leftOut } = await ask('record', { on: false }, { policy });
  assert.deepEqual([got, leftOut], [['before', 'after'], true]);
});

test('addresses lose their keys, wherever they stand', () => {
  for (const [given, left] of [
    ['https://app.example/cb#access_token=S3CRET&expires_in=3600', 'https://app.example/cb#access_token=…&expires_in=3600'],
    ['https://app.example/cb?lang=en#id_token=S3CRET', 'https://app.example/cb?lang=en#id_token=…'],
    ['https://eva:S3CRET@intra.example/x', 'https://intra.example/x'],
    ['https://a.example/?pwd=S3CRET&jwt=S3CRET&otp=1&sid=S3CRET&accesskey=S3CRET&side=left&shipping=fast&keyword=lamp', 'https://a.example/?pwd=…&jwt=…&otp=…&sid=…&accesskey=…&side=left&shipping=fast&keyword=lamp'],
    ['https://a.example/#/users?tab=a&authToken=S3CRET', 'https://a.example/#/users?tab=a&authToken=…'],
    ['https://a.example/page;jsessionid=S3CRET?x=1', 'https://a.example/page;jsessionid=…?x=1'],
    ['https://a.example/login?next=%2Fcb%3Ftoken%3DS3CRET&lang=en', 'https://a.example/login?next=…&lang=en'],
    ['https://a.example/login?next=%2Flist%3Fpage%3D2', 'https://a.example/login?next=%2Flist%3Fpage%3D2'],
    ["Access to fetch at 'https://api.example/v1?api_key=S3CRET' from origin 'https://a.example' has been blocked", "Access to fetch at 'https://api.example/v1?api_key=…' from origin 'https://a.example' has been blocked"],
  ]) assert.equal(withoutSecrets(given), left);
  assert.ok(cleanAddress(`https://a.example/${'x'.repeat(500)}`).length <= 240);
});

test('a step waits for the requests that began with it, and for no others', async () => {
  const request = (begun, more = {}) => ({ type: 'fetch', begun, ...more });
  const waits = async (requests, change = () => {}, since = Date.now()) => { const tab = { traffic: new Map(requests(since).map((one, i) => [i, one])) }; change(tab, since); const at = Date.now(); await settled(tab, since); return Date.now() - at; };
  // A line to the server that was open before, a picture, a request of the page before.
  assert.ok(await waits((now) => [request(now - 1), request(now, { type: 'image' }), request(now, { left: true }), request(now, { ms: 5 })]) < 60);
  // Its own request, and the one that follows it.
  const chained = await waits((now) => [request(now)], (tab, now) => { setTimeout(() => { tab.traffic.get(0).ms = 200; tab.traffic.set(1, request(now + 200)); }, 200); setTimeout(() => { tab.traffic.get(1).ms = 200; }, 400); });
  assert.ok(chained >= 480 && chained < 1500, String(chained));
  // One that never ends holds it for two seconds; a question of the page for no time at all.
  const endless = await waits((now) => [request(now)]);
  assert.ok(endless >= 1950 && endless < 3500, String(endless));
  assert.ok(await waits((now) => [request(now)], (tab) => { tab.dialog = {}; }) < 60);
});

test('files: one that another agent or the user fetches in the same second is not taken', async () => {
  // Chrome tells the tab first, and its list gets the file of somebody else before the right one.
  const url = 'https://shop.example/mine.csv';
  const list = (name) => { const id = files.size + 1; files.set(id, { id, url: `https://shop.example/${name}`, finalUrl: `https://shop.example/${name}`, state: 'complete', filename: `C:\\Downloads\\${name}`, fileSize: 8, bytesReceived: 8, totalBytes: 8 }); chrome.downloads.onCreated.fire(files.get(id)); return id; };
  await withSession(TAB, () => {});
  actionStarts(TAB); // both files begin during a step of the agent
  cdp('Page.downloadWillBegin', { url, suggestedFilename: 'mine.csv' });
  list('of-the-user.pdf');
  setTimeout(() => list('mine.csv'), 300);
  assert.equal((await ask('download')).file.name, 'mine.csv');
  // Nor when the right one never comes.
  cdp('Page.downloadWillBegin', { url: 'https://shop.example/blocked.csv', suggestedFilename: 'blocked.csv' });
  list('another-of-the-user.pdf');
  assert.equal((await refusal(ask('download'))).code, 'DOWNLOAD_FAILED');
  actionEnds(TAB);
});
