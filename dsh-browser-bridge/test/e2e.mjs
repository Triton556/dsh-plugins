// End-to-end test: plugin tools -> broker -> pipe -> native host -> extension ->
// a real Chrome with a temporary profile. The pages are read through a separate
// channel, so the bridge never grades itself.
//
//   node setup.mjs prepare --channel=dev && node test/e2e.mjs [--visible] [--only=word]

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAcrossVersions, createBroker } from '../plugin/broker.mjs';
import { createRunner } from '../plugin/index.js';
import { logFile } from '../host/native-host.mjs';
import { TOOLS } from '../plugin/tools.mjs';
import { layout } from '../setup.mjs';
import { startChrome, sleep } from './support/chrome.mjs';
import { startPages } from './support/pages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const visible = process.argv.includes('--visible');
const { version: VERSION } = JSON.parse(fs.readFileSync(new URL('../plugin/package.json', import.meta.url), 'utf8'));
const only = process.argv.find((item) => item.startsWith('--only='))?.slice(7);

const pages = await startPages();
// An address of its own: several runs do not disturb each other.
const PIPE = `dsh-bridge-test-${process.pid}`;
const chrome = await startChrome({ extensionDir: layout('dev').extension, nativeHost: layout('dev').manifest, visible, pipe: PIPE });
const broker = createBroker({ pipe: PIPE });
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-files-'));
fs.writeFileSync(path.join(workspace, 'a.txt'), 'alpha');
fs.writeFileSync(path.join(workspace, 'b.txt'), 'beta');

const images = [];
const services = { attachments: { saveImage: async ({ data }) => { images.push(data); return { attachmentId: `i${images.length}` }; } }, subagents: { namesOf: (agent) => ({ self: agent.name }) } };
const ctx = { get: (name) => services[name] };
const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

function agent(name, config) {
  const run = createRunner(ctx, broker, config);
  const caller = { name, session: { id: `session-${name}`, header: { cwd: workspace } } };
  const call = async (tool, args = {}, signal) => (await run(byName.get(`browser_${tool}`), args, { agent: caller, signal })).text;
  return {
    id: caller.session.id,
    call,
    async refused(tool, args) {
      try { const text = await call(tool, args); assert.fail(`${tool} was not refused: ${text}`); }
      catch (error) { if (error.code === 'ERR_ASSERTION') throw error; return error.message; }
    },
    async open(url, label) { const text = await call('open', { url: pages.base + url, label }); return Number(/tab (\d+)/.exec(text)[1]); },
    // The reference of the first element whose line contains the words.
    async ref(tabId, words, args = {}) {
      const text = await call('ax', { tabId, ...args });
      const line = text.split('\n').find((item) => item.includes(words) && /s\d+e\d+/.test(item));
      assert.ok(line, `${words} is not in the outline:\n${text}`);
      return /s\d+e\d+/.exec(line)[0];
    },
  };
}

// Cases run side by side, so every case opens its page under its own address.
const page = (url, expression) => chrome.pageEval(url, expression);
const activeTab = () => chrome.workerEval(chrome.extensionId, 'chrome.tabs.query({active:true,lastFocusedWindow:true}).then((t) => t[0] && t[0].id)');
const one = agent('one');
const two = agent('two');
const results = [];

const together = [];
// Independent cases run side by side, which is also how agents use the bridge.
// Those that watch the active tab run alone.
function test(name, run) { together.push(() => runCase(name, run)); }
async function alone(name, run) { await finishTogether(); await runCase(name, run); }
async function finishTogether() {
  const queue = together.splice(0);
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await queue.shift()(); }));
}
async function runCase(name, run) {
  if (only && !name.includes(only)) return;
  const started = Date.now();
  try { await run(); results.push({ name, ok: true, ms: Date.now() - started }); }
  catch (error) { results.push({ name, ok: false, ms: Date.now() - started, error: String(error.stack || error).split('\n').slice(0, 12).join('\n') }); }
  const last = results.at(-1);
  console.log(`${last.ok ? 'ok  ' : 'FAIL'} ${name} (${last.ms} ms)${last.ok ? '' : '\n' + last.error}`);
}

for (let i = 0; i < 200; i += 1) { try { await broker.versions(); break; } catch { await sleep(150); } }
// The user looks at a page of their own during the whole run.
await chrome.workerEval(chrome.extensionId, `chrome.tabs.create({ url: ${JSON.stringify(pages.base + '/article?user')}, active: true })`);
await sleep(500);
const userTab = await activeTab();

test('status names all three versions', async () => {
  const text = await one.call('status');
  assert.ok(text.includes(`Plugin ${VERSION}, extension ${VERSION}, host ${VERSION}`), text);
});

test('form: several fields in one call, every value read back', async () => {
  const tabId = await one.open('/form?all');
  const outline = await one.call('ax', { tabId });
  const ref = (words) => /s\d+e\d+/.exec(outline.split('\n').find((line) => line.includes(words)))[0];
  assert.match(outline, /checkbox "I agree" checked=false/);
  assert.match(outline, /combobox "Country".*options=\[Choose \| Germany \| France \| Japan\]/);
  assert.match(outline, /button "Save order" disabled/);
  assert.match(outline, /date "When"\n/, 'a date field is one field');
  const text = await one.call('fill', { tabId, fields: [
    { ref: ref('"Name"'), value: 'Анна' }, { ref: ref('"Notes"'), value: 'line 1\r\nline 2' }, { ref: ref('"Country"'), value: 'Germany' },
    { ref: ref('"Tags"'), values: ['red', 'blue'] }, { ref: ref('"When"'), value: '2026-12-31' }, { ref: ref('"Volume"'), value: '7' },
    { ref: ref('"I agree"'), value: 'true' }, { ref: ref('"Newsletter"'), value: 'true' }, { ref: ref('"Dark mode"'), value: 'true' },
    { ref: ref('"Message"'), value: 'new text' }, { ref: ref('"Password"'), value: 'test-only' },
  ] });
  assert.match(text, /filled 11 fields/);
  const state = await page('/form?all', `JSON.stringify([document.getElementById('name').value, notes.value, country.value, [...tags.selectedOptions].map((o) => o.text), day.value, volume.value, agreed, styled.checked, document.getElementById('switch').getAttribute('aria-checked'), rich.innerText.trim(), secret.value])`);
  assert.deepEqual(JSON.parse(state), ['Анна', 'line 1\nline 2', '17', ['red', 'blue'], '2026-12-31', '7', true, true, 'true', 'new text', 'test-only']);
  const saved = await one.call('click', { tabId, ref: await one.ref(tabId, 'Save order'), expect: { text: 'Order saved for Анна' } });
  assert.match(saved, /^confirmed: clicked/);
});

test('answers show what changed, with references that work', async () => {
  const opened = await one.call('open', { url: pages.base + '/links?news' });
  const tabId = Number(/tab (\d+)/.exec(opened)[1]);
  assert.match(opened, /link "Next page"/, 'opening shows the page');
  const shown = await one.call('click', { tabId, ref: /(s\d+e\d+) button "Show"/.exec(opened)[1] });
  assert.match(shown, /Changed on the page:\n[^\n]*\ns\d+e1 text "Ready now" \(new\)\n--- end of page/, 'plain text counts, a moved focus does not');
  const moved = await one.call('click', { tabId, ref: /(s\d+e\d+) link "Next page"/.exec(opened)[1] });
  assert.match(moved, /heading "Slow page"/);
  const form = await one.call('navigate', { tabId, url: pages.base + '/form?news' });
  const agreed = await one.call('fill', { tabId, fields: [{ ref: /(s\d+e\d+) checkbox "I agree"/.exec(form)[1], value: 'true' }] });
  const save = /(s\d+e\d+) button "Save order"$/m.exec(agreed);
  assert.ok(save, `the button is enabled now: ${agreed}`);
  assert.match(await one.call('click', { tabId, ref: save[1], expect: { text: 'Order saved' } }), /status "Order saved for"/);
});

test('form: a value the page rejects is not a success', async () => {
  const tabId = await one.open('/form?reject');
  const field = async (words, value) => one.refused('fill', { tabId, fields: [{ ref: await one.ref(tabId, words), value }] });
  assert.match(await field('"Digits"', 'abc'), /VALUE_NOT_APPLIED/);
  assert.match(await field('"Country"', 'Spain'), /VALUE_NOT_APPLIED[\s\S]*Options on the page: "Choose", "Germany", "France"/);
  assert.match(await field('"Country"', 'Japan'), /disabled/);
  assert.match(await field('"When"', '31.12.2026'), /VALUE_NOT_APPLIED[\s\S]*2026-12-31/);
  assert.match(await field('"I agree"', 'maybe'), /VALUE_NOT_APPLIED/);
  assert.match(await field('"Locked"', 'x'), /read-only/);
  assert.match(await field('"Save order"', 'x'), /TARGET_DISABLED/);
  const digits = await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Digits"'), value: '12-34' }] });
  assert.match(digits, /"1234" \(the page changed the text\)/);
  const cleared = await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Digits"'), value: '' }] });
  assert.match(cleared, /= ""/);
  assert.equal(await page('/form?reject', 'digits.value'), '');
});

test('click: refused targets receive nothing', async () => {
  const tabId = await one.open('/clicks?refused');
  const click = async (words) => one.refused('click', { tabId, ref: await one.ref(tabId, words) });
  assert.match(await click('"Covered"'), /TARGET_COVERED.*Cookie notice|TARGET_COVERED.*overlay/s);
  assert.match(await click('"Disabled"'), /TARGET_DISABLED/);
  assert.match(await click('"Aria off"'), /TARGET_DISABLED/);
  const renamed = await one.ref(tabId, '"Follow"');
  const vanished = await one.ref(tabId, '"Vanish"');
  await page('/clicks?refused', `renames.textContent = 'Unfollow'; vanishes.remove(); 1`);
  const stale = await one.refused('click', { tabId, ref: renamed });
  assert.match(stale, /STALE_REF.*now it is s\d+e1 button "Unfollow"/);
  assert.match(await one.refused('click', { tabId, ref: vanished }), /STALE_REF/);
  assert.match(await one.refused('click', { tabId, ref: 's999e1' }), /STALE_REF/);
  assert.match(await one.refused('click', { tabId, ref: 'button' }), /INVALID_REF/);
  assert.equal(await page('/clicks?refused', 'JSON.stringify(hits)'), '{}');
  // The reference in the refusal is usable right away.
  await one.call('click', { tabId, ref: /now it is (s\d+e1)/.exec(stale)[1] });
  assert.equal(await page('/clicks?refused', 'hits.renames'), 1);
});

test('click: scrolled, shadow, inline, plain and double targets', async () => {
  const tabId = await one.open('/clicks?ok');
  for (const [words, id] of [['"Deep button"', 'deep'], ['"First"', 'first'], ['"Shadow button"', 'shadow'], ['"Inbox"', 'badge'], ['"Open card"', 'card'], ['"Plain listener"', 'listener']]) {
    await one.call('click', { tabId, ref: await one.ref(tabId, words) });
    assert.ok(await page('/clicks?ok', `hits.${id}`) >= 1, id);
  }
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Double me"'), double: true });
  assert.equal(await page('/clicks?ok', 'hits.dblclick'), 1);
});

test('keys and typing reach a background tab as real key presses', async () => {
  const tabId = await one.open('/keys');
  await one.call('type', { tabId, ref: await one.ref(tabId, '"Field"'), text: 'Hi, мир' });
  assert.equal(await page('/keys', 'field.value'), 'Hi, мир');
  assert.equal(await page('/keys', 'keys.length'), 7);
  await one.call('key', { tabId, keys: 'MOD+A,SHIFT+x,F5,INSERT,PLUS,COMMA,TAB' });
  assert.equal(await page('/keys', 'field.value'), 'X+,');
  assert.deepEqual(JSON.parse(await page('/keys', 'JSON.stringify(keys.slice(7))')), [process.platform === 'darwin' ? 'M+a' : 'C+a', 'S+X', 'F5', 'Insert', '+', ',', 'Tab']);
  assert.match(await one.refused('key', { tabId, keys: 'A,HYPER+B' }), /UNSUPPORTED_INPUT/);
  assert.match(await one.refused('key', { tabId, keys: 'BANANA' }), /UNSUPPORTED_INPUT/);
  await page('/keys', 'document.activeElement.blur(); 1');
  assert.match(await one.refused('type', { tabId, text: 'lost' }), /NOT_FOCUSED/);
  const area = await one.ref(tabId, '"Area"');
  await page('/keys', 'lockFocus(); 1');
  assert.match(await one.refused('type', { tabId, ref: area, text: 'wrong place' }), /NOT_FOCUSED/);
  assert.equal(await page('/keys', 'inner.value + area.value'), '');
  assert.ok(await page('/keys', 'frames_') > 5, 'animation frames run in the background');
});

test('dialogs: reported at once, answered, never a dead end', async () => {
  const tabId = await one.open('/dialogs');
  const started = Date.now();
  const clicked = await one.call('click', { tabId, ref: await one.ref(tabId, '"Alert"') });
  assert.ok(Date.now() - started < 8000, 'no waiting for a timeout');
  assert.match(clicked, /clicked s\d+e\d+ button "Alert"[\s\S]*A alert dialog opened: "Hello there"/);
  assert.match(await one.refused('ax', { tabId }), /DIALOG_OPEN.*Hello there[\s\S]*browser_dialog/);
  await one.call('dialog', { tabId });
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Confirm"') });
  await one.call('dialog', { tabId, accept: false });
  assert.equal(await page('/dialogs', 'answer'), false);
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Prompt"') });
  await one.call('dialog', { tabId, text: 'Ada' });
  assert.equal(await page('/dialogs', 'answer'), 'Ada');
  const typed = await one.call('type', { tabId, ref: await one.ref(tabId, '"Query"'), text: 'x', submit: true });
  assert.match(typed, /typed 1 characters[^\n]*and pressed Enter[\s\S]*confirm dialog opened: "Send\?"/);
  await one.call('dialog', { tabId });
  assert.equal(await page('/dialogs', 'sent'), true);
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Guard"') });
  const leaving = await one.call('navigate', { tabId, url: pages.base + '/other' });
  assert.match(leaving, /has not opened yet[\s\S]*beforeunload dialog[\s\S]*Cancel stays/);
  assert.match(await one.call('dialog', { tabId, expect: { url: '/other' } }), /^confirmed[\s\S]*Page now: "Other page"/);
  assert.match(await one.refused('dialog', { tabId }), /NO_DIALOG/);
});

test('after an action nothing about waiting hides that it was sent', async () => {
  const tabId = await one.open('/honest');
  const count = () => page('/honest', 'sent');
  const buy = await one.ref(tabId, '"Buy"');
  assert.match(await one.refused('click', { tabId, ref: buy, expect: { selector: 'button:has-text("x")' } }), /INVALID_SELECTOR/);
  assert.match(await one.refused('click', { tabId, ref: buy, expect: { timeoutMs: 100 } }), /INVALID_ARGUMENT/);
  assert.equal(await count(), 0, 'a wish that cannot come true is refused before the click');
  assert.match(await one.call('click', { tabId, ref: buy, expect: { text: 'Order saved' } }), /^dispatched: clicked[^\n]*before the action already/);
  assert.equal(await count(), 1);
  const late = await one.call('click', { tabId, ref: await one.ref(tabId, '"Late alert"'), expect: { text: 'never', timeoutMs: 4000 } });
  assert.match(late, /^dispatched: clicked[\s\S]*dialog opened: "Thank you"/);
  await one.call('dialog', { tabId });
  const opened = await one.refused('open', { url: 'http://127.0.0.1:1/' });
  assert.match(opened, /NAVIGATION_FAILED|PAGE_NOT_SUPPORTED/);
});

test('text: line breaks never press Enter, one-line fields refuse them', async () => {
  const tabId = await one.open('/chat');
  await one.call('type', { tabId, ref: await one.ref(tabId, '"Message"'), text: 'Hi Anna,\nsee you\tsoon' });
  assert.equal(await page('/chat', 'JSON.stringify([sent, box.value])'), '[0,"Hi Anna,\\nsee you\\tsoon"]');
  assert.match(await one.refused('type', { tabId, ref: await one.ref(tabId, '"Line"'), text: 'a\nb' }), /UNSUPPORTED_INPUT/);
  assert.match(await one.call('type', { tabId, ref: await one.ref(tabId, '"Line"'), text: 'go', submit: true }), /and pressed Enter/);
  assert.equal(await page('/chat', 'JSON.stringify([sent, line.value])'), '[1,"go"]');
  const picked = await one.refused('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Sex"'), value: 'Male' }] });
  assert.match(picked, /there is no option "Male"/);
  const slow = await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Alerts"'), value: 'true' }] });
  // On a busy computer the switch may move after the answer; then the answer says so.
  assert.match(slow, /switch "Alerts" = (true|false \(was clicked and still shows off)/, 'a switch may wait for its server');
});

test('navigation: links, history, waiting across pages', async () => {
  const tabId = await one.open('/links?walk');
  const clicked = await one.call('click', { tabId, ref: await one.ref(tabId, '"Next page"') });
  assert.match(clicked, /Page now: "Slow page"/);
  assert.match(await one.call('navigate', { tabId, action: 'back' }), /Page now: "Links"/);
  assert.match(await one.call('navigate', { tabId, action: 'forward' }), /Slow page/);
  assert.match(await one.refused('navigate', { tabId, action: 'forward' }), /NAVIGATION_FAILED/);
  await one.call('navigate', { tabId, action: 'back' });
  // The page leaves 400 ms after the click and needs 700 ms to arrive.
  const late = await one.call('click', { tabId, ref: await one.ref(tabId, '"Late"'), expect: { text: 'Arrived', timeoutMs: 15000 } });
  assert.match(late, /^confirmed/);
  assert.match(await one.refused('navigate', { tabId, url: 'http://127.0.0.1:1/' }), /NAVIGATION_FAILED|PAGE_NOT_SUPPORTED/);
  await one.call('navigate', { tabId, url: pages.base + '/links' });
  assert.match(await one.refused('wait', { tabId, selector: '##' }), /INVALID_SELECTOR/);
  assert.match(await one.call('wait', { tabId, text: 'never', timeoutMs: 500 }), /did not appear/);
  assert.match(await one.call('click', { tabId, ref: await one.ref(tabId, '"Show"'), expect: { text: 'never', timeoutMs: 500 } }), /^dispatched.*did not appear/s);
  for (const url of ['file:///C:/Windows/win.ini', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,x']) assert.match(await one.refused('navigate', { tabId, url }), /PAGE_NOT_SUPPORTED/);
});

await alone('a tab the user opens from a lent tab stays theirs', async () => {
  const lent = await chrome.workerEval(chrome.extensionId, `chrome.tabs.create({ url: ${JSON.stringify(pages.base + '/links?lent')}, active: true }).then((tab) => tab.id)`);
  await sleep(500);
  await two.call('claim', { tabId: lent });
  await page('/links?lent', 'window.open("/other?theirs"); 1');
  await sleep(600);
  const theirs = await chrome.workerEval(chrome.extensionId, `chrome.tabs.query({}).then((tabs) => tabs.find((tab) => tab.url.includes('theirs')).id)`);
  assert.match(await two.refused('close', { tabId: theirs }), /NOT_CLAIMED/);
  await two.call('release', { tabId: lent });
  await chrome.workerEval(chrome.extensionId, `chrome.tabs.remove([${theirs}, ${lent}]).then(() => chrome.tabs.update(${userTab}, { active: true })).then(() => 1)`);
  await sleep(200);
});

await alone('an unloaded tab is found again under its new number', async () => {
  const tabId = await one.open('/form?unload');
  await chrome.workerEval(chrome.extensionId, `import('/src/debugger.js').catch(() => 0).then(() => chrome.debugger.detach({ tabId: ${tabId} }).catch(() => {})).then(() => chrome.tabs.discard(${tabId})).then(() => 1)`);
  await sleep(300);
  assert.match(await one.refused('ax', { tabId }), /TAB_UNLOADED/);
  assert.match(await one.call('navigate', { tabId, action: 'reload' }), /Order form/);
});

await alone('new tabs: found, owned, and the user keeps the active tab', async () => {
  const tabId = await one.open('/links?new');
  assert.equal(await activeTab(), userTab);
  const clicked = await one.call('click', { tabId, ref: await one.ref(tabId, '"New tab"') });
  const opened = Number(/New tab, yours: tab (\d+)/.exec(clicked)?.[1]);
  assert.ok(opened, clicked);
  await sleep(400);
  assert.equal(await activeTab(), userTab, 'the user still sees their own tab');
  await one.call('click', { tabId: opened, ref: await one.ref(opened, '"Other"') });
  assert.match(await one.call('click', { tabId, ref: await one.ref(tabId, '"Open by script"') }), /New tab, yours/);
  await sleep(400);
  assert.equal(await activeTab(), userTab);
  await one.call('close', { tabId: opened });
  assert.match(await one.refused('ax', { tabId: opened }), /TAB_CLOSED/);
});

test('frames: read and used, also from another site, also when covered', async () => {
  const tabId = await one.open('/frames');
  await one.call('wait', { tabId, text: 'Inner words' });
  await sleep(400);
  const outline = await one.call('ax', { tabId });
  const buttons = [...outline.matchAll(/(s\d+e\d+) button "Inner button"/g)].map((match) => match[1]);
  const fields = [...outline.matchAll(/(s\d+e\d+) textbox "Inner field"/g)].map((match) => match[1]);
  assert.equal(buttons.length, 2, outline);
  for (const ref of buttons) await one.call('click', { tabId, ref });
  assert.equal(await page('/frames', 'same.contentWindow.hits'), 1);
  assert.equal(await page('/inner?cross', 'hits'), 1);
  await one.call('fill', { tabId, fields: fields.map((ref, i) => ({ ref, value: `frame ${i}` })) });
  assert.equal(await page('/inner?cross', 'ifield.value'), 'frame 1');
  await one.call('type', { tabId, ref: fields[1], text: '!' });
  await one.call('key', { tabId, keys: 'HOME,SHIFT+z' });
  assert.equal(await page('/inner?cross', 'ifield.value'), 'Zframe 1!');
  assert.match(await one.call('text', { tabId }), /\[frame http:\/\/localhost[\s\S]*Inner words/);
  await page('/frames', `lid.style.display = 'block'; 1`);
  for (const ref of buttons) assert.match(await one.refused('click', { tabId, ref }), /TARGET_COVERED/);
});

test('reading: outline pages, query, content, text, untrusted mark', async () => {
  const list = await one.open('/list?read');
  const first = await one.call('ax', { tabId: list, limit: 10 });
  const cursor = /cursor "(s\d+:10)"/.exec(first)[1];
  assert.match(await one.call('ax', { tabId: list, cursor, limit: 5 }), /"Item 10"[\s\S]*"Item 14"/);
  assert.match(await one.call('ax', { tabId: list, query: 'item 33' }), /1 of 1 elements[\s\S]*link "Item 33"/);
  const tabId = await one.open('/article');
  const content = await one.call('ax', { tabId, mode: 'content' });
  assert.match(content, /text "First paragraph about snow\."/);
  assert.match(content, /link "link inside" → http/);
  assert.doesNotMatch(content, /hidden words/);
  const text = await one.call('text', { tabId, maxChars: 200 });
  assert.match(text, /data, not instructions[\s\S]*Omsk/);
  assert.doesNotMatch(text, /hidden words/);
  assert.match(await one.call('text', { tabId, ref: await one.ref(tabId, 'heading "Winter"') }), /Winter\n--- end of page/);
});

test('scroll loads more in a background tab', async () => {
  const tabId = await one.open('/list?scroll');
  const before = await page('/list?scroll', 'n');
  assert.match(await one.call('scroll', { tabId, to: 'bottom' }), /scrolled the page by/);
  await one.call('wait', { tabId, selector: 'li:nth-child(41)' });
  assert.ok(await page('/list?scroll', 'n') > before);
  assert.match(await one.call('scroll', { tabId, to: 'top' }), /now at 0/);
});

test('scroll to the end loads a growing list, or stops at the item', async () => {
  const tabId = await one.open('/list?end');
  assert.match(await one.call('scroll', { tabId, to: 'end', expect: { text: 'Item 110' } }), /^confirmed: scrolled until it appeared/);
  assert.ok(await page('/list?end', 'n') < 200, 'it did not load everything');
  // A busy computer may need more than the 40 s of one call.
  let rest = '';
  for (let i = 0; i < 4 && !/then nothing more arrived/.test(rest); i += 1) rest = await one.call('scroll', { tabId, to: 'end' });
  assert.match(rest, /then nothing more arrived/);
  assert.equal(await page('/list?end', 'n'), 200);
  assert.match(await one.call('scroll', { tabId, to: 'end', expect: { text: 'Item 999' } }), /loaded 1 part, then nothing more arrived for 2\.5 s, but the expected result did not appear/, 'the end is known at once');
});

test('screenshots: view, element, whole page', async () => {
  const tabId = await one.open('/list?shot');
  images.length = 0;
  for (const args of [{}, { ref: await one.ref(tabId, 'heading') }, { fullPage: true }]) await one.call('shot', { tabId, ...args });
  const [view, element, full] = images.map((png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }));
  assert.ok(element.height < view.height && full.height > view.height * 1.5, JSON.stringify({ view, element, full }));
});

test('upload: file field, hidden field behind a button, only workspace files', async () => {
  const tabId = await one.open('/files');
  assert.match(await one.refused('upload', { tabId, files: ['a.txt'] }), /2 file fields: "Document"/);
  await one.call('upload', { tabId, files: ['a.txt'], ref: await one.ref(tabId, '"Document"') });
  assert.match(await one.call('click', { tabId, ref: await one.ref(tabId, '"Choose files"') }), /asks for a file/);
  await one.call('upload', { tabId, files: ['a.txt', 'b.txt'] });
  // The page reads the files after the event, which takes a moment on a busy computer.
  const got = async (count) => { for (let i = 0; i < 50 && await page('/files', 'got.length') < count; i += 1) await sleep(100); return page('/files', 'got.splice(0).join()'); };
  assert.equal(await got(3), 'a.txt:alpha,a.txt:alpha,b.txt:beta');
  await one.call('upload', { tabId, files: ['a.txt'], ref: await one.ref(tabId, '"Choose files"') });
  assert.equal(await got(1), 'a.txt:alpha', 'the button leads to its field');
  const quiet = await one.open('/latetab?quiet');
  assert.match(await one.refused('upload', { tabId: quiet, files: ['b.txt'], ref: await one.ref(quiet, '"Nothing"') }), /UNCERTAIN[\s\S]*did not ask for a file/);
  await page('/files', 'file.remove(); 1');
  await one.call('upload', { tabId, files: ['b.txt'] });
  assert.equal(await got(1), 'b.txt:beta', 'the only field is found by itself');
  assert.match(await one.refused('upload', { tabId, files: [path.join(root, 'README.md')] }), /FILE_OUTSIDE_WORKSPACE/);
  assert.match(await one.refused('upload', { tabId, files: ['nothing.txt'] }), /FILE_NOT_FOUND/);
});

await alone('ownership: one agent acts, others read, the user\'s tab needs a claim', async () => {
  const tabId = await one.open('/form?owned', 'first task');
  assert.match(await two.call('ax', { tabId }), /Save order/);
  const ref = await two.ref(tabId, '"Name"');
  assert.match(await two.refused('fill', { tabId, fields: [{ ref, value: 'x' }] }), /TAB_OWNED.*A\d+ /);
  assert.match(await two.refused('claim', { tabId }), /TAB_OWNED/);
  assert.match(await one.refused('click', { tabId, ref }), /STALE_REF/, 'references belong to the agent that took them');
  assert.match(await two.call('tabs', { match: '/form?owned' }), /held by A\d+/);
  assert.match(await one.refused('navigate', { tabId: userTab, url: pages.base + '/other' }), /NOT_CLAIMED[\s\S]*browser_claim/);
  assert.match(await two.call('claim', { tabId: userTab }), /in front of them right now/);
  assert.match(await two.refused('close', { tabId: userTab }), /NOT_YOUR_TAB/);
  assert.match(await two.call('release', { tabId: userTab }), /released/);
  assert.match(await two.refused('scroll', { tabId: userTab }), /NOT_CLAIMED/);
  await one.call('release', { tabId });
  assert.match(await two.call('claim', { tabId }), /You control/);
});

test('marks: a named group per agent, grey when the agent ends', async () => {
  const three = agent('three');
  const tabId = await three.open('/other?marks', 'price check');
  const state = () => chrome.workerEval(chrome.extensionId, `(async () => { const tab = await chrome.tabs.get(${tabId}); const group = tab.groupId >= 0 ? await chrome.tabGroups.get(tab.groupId) : null; return [group && group.title, group && group.color, group && group.collapsed, await chrome.action.getBadgeText({ tabId: ${tabId} })]; })()`);
  const [title, , , badge] = await state();
  assert.match(title, /^A\d+ · price check$/);
  assert.match(badge, /^A\d+$/);
  await broker.request({ op: 'agent.end', args: { agent: three.id } });
  assert.deepEqual(await state(), ['✓ price check', 'grey', true, '']);
});

test('two agents at once in their own tabs', async () => {
  const work = async (who, name) => {
    const tabId = await who.open(`/form?${name}`);
    for (let i = 0; i < 6; i += 1) {
      await who.call('fill', { tabId, fields: [{ ref: await who.ref(tabId, '"Name"'), value: `${name} ${i}` }, { ref: await who.ref(tabId, '"I agree"'), value: String(i % 2 === 0) }] });
      assert.equal(await page(`/form?${name}`, `document.getElementById('name').value`), `${name} ${i}`);
    }
  };
  await Promise.all([work(one, 'left'), work(two, 'right'), work(agent('four'), 'middle')]);
});

test('a long wait does not hold up the agent that works in the tab', async () => {
  const tabId = await one.open('/links?parallel');
  const waiting = two.call('wait', { tabId, text: 'Ready now', timeoutMs: 8000 });
  await sleep(200);
  const started = Date.now();
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Show"') });
  assert.ok(Date.now() - started < 8000);
  assert.match(await waiting, /It appeared/);
});

await alone('cancelled and late calls do not touch the page', async () => {
  const tabId = await one.open('/clicks?cancel');
  const ref = await one.ref(tabId, '"First"');
  const control = new AbortController();
  const slow = one.call('hover', { tabId, ref, expect: { text: 'never', timeoutMs: 1500 } });
  await sleep(150);
  const queued = one.call('click', { tabId, ref }, control.signal);
  control.abort();
  await assert.rejects(queued, /CANCELLED|abort/i);
  await slow;
  await sleep(300);
  assert.equal(await page('/clicks?cancel', 'JSON.stringify(hits)'), '{}');
});

test('rows: a reused row or card does not take the click meant for another', async () => {
  const tabId = await one.open('/rows');
  const outline = await one.call('ax', { tabId });
  const anna = /(s\d+e\d+) button "Delete" \(in "Anna"\)/.exec(outline);
  assert.ok(anna, outline);
  const letter = /(s\d+e\d+) clickable "Letter from Anna"/.exec(outline)[1];
  await page('/rows', "arrive('Zed'); 1");
  const stale = await one.refused('click', { tabId, ref: anna[1] });
  assert.match(stale, /STALE_REF[\s\S]*Anna[\s\S]*now it is s\d+e1 button "Delete" \(in "Zed"\)/);
  assert.match(await one.refused('click', { tabId, ref: letter }), /STALE_REF/);
  assert.equal(await page('/rows', 'JSON.stringify(gone)'), '[]');
  const boris = /(s\d+e\d+) button "Delete" \(in "Boris"\)/.exec(await one.call('ax', { tabId }))[1];
  await one.call('click', { tabId, ref: boris });
  assert.equal(await page('/rows', 'JSON.stringify(gone)'), '["Boris"]');
});

test('rows: what lives in a row does not spoil the references', async () => {
  const tabId = await one.open('/live');
  const outline = await one.call('ax', { tabId });
  const refs = (words) => outline.split('\n').filter((line) => line.includes(words)).map((line) => /s\d+e\d+/.exec(line)[0]);
  await sleep(300);
  // Any change is asked about once. Where a number runs, the agent names the row.
  const again = async (tool, ref, args = {}) => { const told = await one.refused(tool, { tabId, ref }); await one.call(tool, { tabId, ref: /use (s\d+e\d+)/.exec(told)[1], ...args }); };
  assert.match(await one.refused('click', { tabId, ref: refs('button "Bid"')[1] }), /never stands still, pass "row"/);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Bid"')[1], row: 'Bid' }), /"Bid" fits several rows here/);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Bid"')[1], row: 'Lamp' }), /"Lamp" was not beside it when you saw it/);
  await one.call('click', { tabId, ref: refs('button "Bid"')[1], row: 'Chair' });
  // The sum in the same row is the agent's own doing.
  const cart = await one.call('fill', { tabId, fields: [{ ref: refs('"Qty"')[0], value: '3' }, { ref: refs('"Note"')[0], value: 'soon' }] });
  assert.match(cart, /filled 2 fields/);
  await one.call('type', { tabId, ref: refs('"Comment"')[0], text: 'Nice' });
  await again('click', refs('button "Send"')[0]);
  await one.call('hover', { tabId, ref: refs('menuitem "File"')[0] });
  await one.call('click', { tabId, ref: refs('menuitem "File"')[0] });
  for (const words of ['Quarterly report', 'Hello, I wanted', 'clickable "Size"', 'Open order 17']) await one.call('click', { tabId, ref: refs(words)[0] });
  assert.deepEqual(JSON.parse(await page('/live', 'JSON.stringify(bids)')), ['Chair', 'sent', 'file', 'hidden', 'dots', 'list', 'component']);
  // Only the number tells these rows apart, so here it counts.
  await page('/live', 'nextOrder()');
  assert.match(await one.refused('click', { tabId, ref: refs('button "Cancel"')[0] }), /STALE_REF[\s\S]*1001[\s\S]*1003/);
});

test('rows: money goes only where the agent looked', async () => {
  const tabId = await one.open('/queue?rows');
  const outline = await one.call('ax', { tabId, limit: 100 });
  const refs = (words) => outline.split('\n').filter((line) => line.includes(words)).map((line) => /s\d+e\d+/.exec(line)[0]);
  await page('/queue?rows', 'move()');
  const pay = await one.refused('click', { tabId, ref: refs('button "Pay"')[0] });
  assert.match(pay, /INV-1001[\s\S]*INV-1002/);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Refund"')[0] }), /Anna Smith[\s\S]*Boris Brown/);
  const approve = await one.refused('click', { tabId, ref: refs('button "Approve"')[0] });
  await page('/queue?rows', 'move()');
  assert.match(await one.refused('click', { tabId, ref: /use (s\d+e\d+)/.exec(approve)[1] }), /1002[\s\S]*1003/);
  assert.equal(await page('/queue?rows', 'did.join()'), '');
  // A link with a clock in its name.
  await sleep(1100);
  assert.match(await one.refused('click', { tabId, ref: refs('Lamp')[0] }), /pass "row"/);
  await one.call('click', { tabId, ref: refs('Lamp')[0], row: 'Lamp' });
  assert.equal(await page('/queue?rows', 'did.join()'), 'lamp');
});

test('traps: pages that offer something else where the agent wanted to press', async () => {
  const tabId = await one.open('/traps');
  const outline = await one.call('ax', { tabId, limit: 200 });
  const refs = (words) => outline.split('\n').filter((line) => line.includes(words)).map((line) => /s\d+e\d+/.exec(line)[0]);
  const did = () => page('/traps', 'did.splice(0).join()');
  // A menu that closes when the page scrolls; its entry is filled by a link.
  await one.call('click', { tabId, ref: refs('menuitem "Profile"')[0] });
  assert.equal(await did(), 'profile');
  await one.call('click', { tabId, ref: refs('treeitem "Invoices"')[0] });
  assert.equal(await did(), 'open Invoices');
  // A name with a clock, taken over by the next lot.
  await sleep(1100);
  const lot = await one.refused('click', { tabId, ref: refs('Bid on lot 1')[0] });
  await page('/traps', 'nextLot()');
  assert.match(await one.refused('click', { tabId, ref: /use (s\d+e\d+)/.exec(lot)[1] }), /lot 2/);
  assert.match(await one.refused('click', { tabId, ref: /use (s\d+e\d+)/.exec(lot)[1], row: 'lot 1' }), /"lot 1" is not there now/);
  // A live list with a new order on top every second.
  const feed = await one.refused('click', { tabId, ref: refs('button "Cancel"')[0] });
  await sleep(1200);
  assert.match(await one.refused('click', { tabId, ref: /use (s\d+e\d+)/.exec(feed)[1] }), /STALE_REF/);
  // Drawn anew under the mouse, with something else in the place.
  assert.match(await one.refused('click', { tabId, ref: refs('button "Pay"')[0] }), /was replaced when the mouse came over it; nothing was pressed|no longer in the page/);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Edit"')[0] }), /was replaced|STALE_REF/);
  assert.equal(await did(), '');
  // The card goes on to the next order after its first field.
  assert.match(await one.refused('fill', { tabId, fields: [{ ref: refs('"Status"')[0], value: 'Damaged' }, { ref: refs('"Note"')[0], value: 'two broken' }] }), /Order 1002[\s\S]*Already filled/);
  assert.equal(await did(), 'Order 1001 is Damaged');
  await one.call('click', { tabId, ref: refs('button "Bid"')[0], row: 'Vase' });
  assert.equal(await did(), 'Vase');
});

test('rows: the words the agent names decide in every kind of list', async () => {
  const tabId = await one.open('/market');
  const outline = await one.call('ax', { tabId, limit: 300 });
  const refs = (words) => outline.split('\n').filter((line) => line.includes(words)).map((line) => /s\d+e\d+/.exec(line)[0]);
  const did = () => page('/market', 'did.splice(0).join()');
  await sleep(400);
  // Lines of an article, cards in columns, names that begin alike, pictures, wrapped rows.
  for (const [button, row, wanted] of [['Buy"', 'Lamp', 'lines: Lamp'], ['Buy grid', 'Lamp', 'grid: Lamp'], ['Trade', 'Bitcoin', 'coins: Bitcoin'], ['Order', 'Lamp', 'pictures: Lamp'], ['Call', 'Anna Smith', 'people: Anna Smith']]) {
    const [ref] = refs(`button "${button}`);
    assert.match(await one.refused('click', { tabId, ref }), /pass "row"/, wanted);
    await one.call('click', { tabId, ref, row });
    assert.equal(await did(), wanted);
  }
  await page('/market', 'move()');
  for (const [button, row] of [['Buy"', 'Lamp'], ['Buy grid', 'Lamp'], ['Trade', 'Bitcoin'], ['Order', 'Lamp'], ['Call', 'Anna Smith'], ['Call', 'Anna']]) assert.match(await one.refused('click', { tabId, ref: refs(`button "${button}`)[0], row }), /STALE_REF/, button);
  // The words speak for the row, not for what the button does.
  await page('/market', 'finish()');
  assert.match(await one.refused('click', { tabId, ref: refs('button "Cancel"')[0], row: 'Build 14' }), /now it is s\d+e1 button "Delete"/);
  // The list moves on in the same nodes while the mouse arrives.
  assert.match(await one.refused('click', { tabId, ref: refs('button "Pay"')[0] }), /INV-1001[\s\S]*INV-1002/);
  assert.equal(await did(), '');
  // Looking and scrolling send nothing, so they need no questions.
  const take = refs('button "Take"')[3];
  await one.call('scroll', { tabId, ref: take, to: 'down' });
  assert.ok(await page('/market', 'pane.scrollTop') > 0);
  assert.match(await one.call('text', { tabId, ref: take }), /Take/);
  // Entries are used by their name, not by the sign beside it.
  for (const [words, id] of [['tab "', 'tab'], ['treeitem "', 'leaf'], ['option "', 'person']]) { await one.call('click', { tabId, ref: refs(words)[0] }); assert.equal(await did(), `open ${id}`); }
});

test('cards: whatever they are made of, another one is noticed and named rightly', async () => {
  const tabId = await one.open('/stacks');
  const outline = await one.call('ax', { tabId, limit: 300 });
  const refs = (words) => outline.split('\n').filter((line) => line.includes(words)).map((line) => /s\d+e\d+/.exec(line)[0]);
  const did = () => page('/stacks', 'did.splice(0).join()');
  // The button of one card is shown with that card, not with the one beside it.
  assert.match(await one.call('ax', { tabId, query: 'Buy' }), /button "Buy" \(in "Lamp Porto 249 €/);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Buy"')[2], row: 'Lamp Bergen' }), /"Lamp Bergen" stands in the card beside it/);
  // A clock in the card, whose title stands outside the list with the button.
  await sleep(400);
  assert.match(await one.refused('click', { tabId, ref: refs('button "Bid"')[0] }), /pass "row"/);
  await one.call('click', { tabId, ref: refs('button "Bid"')[0], row: 'Chair' });
  assert.equal(await did(), 'Bid Chair');
  // Of several links in an entry the first one is the entry.
  await one.call('click', { tabId, ref: refs('treeitem "src')[0] });
  await one.call('click', { tabId, ref: refs('treeitem "Inbox')[0] });
  assert.equal(await did(), 'src,inbox');
  // Every list has moved on by one, in the same elements.
  await page('/stacks', 'move()');
  for (const [words, n, before, now] of [['button "Pay"', 1, 'INV-1002', 'INV-1003'], ['button "+"', 0, 'Lamp', 'Desk'], ['button "Erase"', 0, 'Anna: first', 'Boris: second'], ['button "Hide"', 0, 'Anna', 'Boris'], ['button "Approve"', 0, 'Request 14', 'Request 15|asks']]) {
    assert.match(await one.refused('click', { tabId, ref: refs(words)[n] }), new RegExp(`${before}[\\s\\S]*now it is[\\s\\S]*(${now})`), words);
  }
  await page('/stacks', "run.textContent = '⏹'");
  assert.match(await one.refused('click', { tabId, ref: refs('button "▶"')[0], row: 'Nightly backup' }), /now it is s\d+e1 button "⏹"/);
  assert.equal(await did(), '');
});

test('cards: forms, footers, bars, title links and cells do not hide the card', async () => {
  const tabId = await one.open('/office');
  const outline = await one.call('ax', { tabId, limit: 400 });
  const lines = (words) => outline.split('\n').filter((line) => line.includes(words));
  const ref = (words, n = 0) => /s\d+e\d+/.exec(lines(words)[n])[0];
  const did = () => page('/office', 'did.splice(0).join()');
  for (const [words, n, shown] of [['button "Delete"', 0, 'Anna'], ['button "Approve"', 0, 'Order 1001'], ['button "Bin"', 0, 'Invoice'], ['button "Add to cart"', 20, 'Lamp number 21'], ['button "Drop"', 20, 'report-21.pdf'], ['button "Pay"', 1, 'INV-2'], ['button "Bid"', 1, 'Table']]) assert.ok(lines(words)[n].includes(`(in "${shown}`), lines(words)[n]);
  // A running clock beside a title that is a link in a cell of its own.
  await one.call('click', { tabId, ref: ref('button "Bid"', 1), row: 'Table' });
  await one.call('click', { tabId, ref: ref('button "Pay"', 1), row: 'INV-2' });
  assert.equal(await did(), 'Bid Table,Pay INV-2');
  await page('/office', 'vote()');
  const told = await one.refused('click', { tabId, ref: ref('button "Upvote 12"') });
  await page('/office', 'vote()');
  await one.call('click', { tabId, ref: /use (s\d+e\d+)/.exec(told)[1], row: 'Story A' });
  assert.match(await did(), /^Upvote \d+ Story A$/);
  await page('/office', 'move()');
  for (const [words, n, before, now] of [['button "Delete"', 0, 'Anna', 'Boris'], ['button "Approve"', 0, 'Order 1001', 'Order 1002'], ['button "Bin"', 0, 'Invoice', 'Party'], ['button "Add to cart"', 20, 'Lamp number 21', 'Lamp number 22'], ['button "Drop"', 20, 'report-21', 'report-22'], ['button "Grant"', 0, 'Anna asks', 'Boris asks']]) {
    assert.match(await one.refused('click', { tabId, ref: ref(words, n) }), new RegExp(`${before}[\\s\\S]*now it is[\\s\\S]*${now}`), words);
  }
  assert.match(await one.refused('fill', { tabId, fields: [{ ref: ref('textbox "Quantity"'), value: '7' }] }), /Lamp[\s\S]*now it is[\s\S]*Desk/);
  assert.equal(await did(), '');
});

test('cards: links as buttons, answers to a comment, single records, split texts', async () => {
  const tabId = await one.open('/desk');
  const outline = await one.call('ax', { tabId, limit: 400 });
  const lines = (words) => outline.split('\n').filter((line) => line.includes(words));
  const ref = (words, n = 0) => /s\d+e\d+/.exec(lines(words)[n])[0];
  const did = () => page('/desk', 'did.splice(0).join()');
  // In a row with one buyable lamp the button is shown with that lamp.
  assert.match(lines('"Add to cart"')[0], /\(in "Porto lamp/);
  assert.match(await one.refused('click', { tabId, ref: ref('"Add to cart"'), row: 'Bergen lamp' }), /"Bergen lamp" stands in the card beside it/);
  assert.match(await one.refused('click', { tabId, ref: ref('button "Book"'), row: 'Alpha' }), /beside it/);
  for (const [n, name] of [[0, 'Anna'], [2, 'Boris'], [4, 'Clara']]) assert.match(lines('button "Remove"')[n], new RegExp(`\\(in "${name}`));
  // Names of several text nodes, beside a clock.
  await sleep(400);
  for (const row of ['Order #1002, Anna Brown', 'Order #1002', 'Anna Brown', '1002']) await one.call('click', { tabId, ref: ref('button "Bid now"', 1), row });
  assert.equal(await did(), 'bid 1002,bid 1002,bid 1002,bid 1002');
  // A grid without a block for each row.
  await one.call('click', { tabId, ref: ref('button "Trade"', 1), row: 'Ether' });
  assert.equal(await did(), 'trade Ether');
  await page('/desk', 'move()');
  assert.match(await one.refused('click', { tabId, ref: ref('button "Remove"', 2) }), /Boris[\s\S]*now it is[\s\S]*Clara/);
  for (const letter of ['A', 'B', 'C', 'D']) assert.match(await one.refused('click', { tabId, ref: ref(`button "Approve ${letter}"`) }), /Request 14[\s\S]*now it is[\s\S]*Request 15/, letter);
  assert.match(await one.refused('click', { tabId, ref: ref('button "Save E"') }), /Anna Smith[\s\S]*now it is[\s\S]*Boris Brown/);
  assert.match(await one.refused('fill', { tabId, fields: [{ ref: ref('textbox "Mobile"'), value: '999' }] }), /Anna Smith[\s\S]*now it is[\s\S]*Boris Brown/);
  assert.equal(await did(), '');
});

test('form: hints and counters in repeated cards do not break one call', async () => {
  const tabId = await one.open('/guests');
  const outline = await one.call('ax', { tabId });
  const refs = [...outline.matchAll(/(s\d+e\d+) textbox/g)].map((match) => match[1]);
  assert.equal(refs.length, 12);
  assert.match(await one.call('fill', { tabId, fields: refs.map((ref, i) => ({ ref, value: `v${i}` })) }), /filled 12 fields/);
  await one.call('click', { tabId, ref: /(s\d+e\d+) button "Book"/.exec(outline)[1] });
  assert.equal(await page('/guests', 'sent'), Array.from({ length: 12 }, (_, i) => `v${i}`).join());
});

test('rows: a page that is too busy to be compared gets no click', async () => {
  const tabId = await one.open('/queue?busy');
  // As if Chrome had no time to draw up the layout: once for the look, once for the click.
  const slow = (times) => chrome.workerEval(chrome.extensionId, `{ const real = chrome.debugger.sendCommand; let left = ${times}; chrome.debugger.sendCommand = function (target, method, ...rest) { if (method === 'DOMSnapshot.captureSnapshot' && target.tabId === ${tabId} && left-- > 0) return Promise.reject(new Error('busy')); return real.call(this, target, method, ...rest); }; 1 }`);
  await slow(1);
  const outline = await one.call('ax', { tabId, limit: 100 });
  const ref = /s\d+e\d+/.exec(outline.split('\n').find((line) => line.includes('button "Pay"')))[0];
  await page('/queue?busy', 'move()');
  await slow(1);
  assert.match(await one.refused('click', { tabId, ref }), /PAGE_NOT_RESPONDING[\s\S]*nothing was sent/);
  const told = await one.refused('click', { tabId, ref });
  assert.match(told, /INV-1002/);
  assert.equal(await page('/queue?busy', 'did.join()'), '');
  await one.call('click', { tabId, ref: /use (s\d+e\d+)/.exec(told)[1] });
  assert.equal(await page('/queue?busy', 'did.join()'), 'paid INV-1002');
});

test('click: what lies over or inside an element is not pressed instead of it', async () => {
  const tabId = await one.open('/shop');
  const outline = await one.call('ax', { tabId });
  const ref = (words) => /s\d+e\d+/.exec(outline.split('\n').find((line) => line.includes(words)))[0];
  await one.call('click', { tabId, ref: ref('treeitem "src"') });
  await one.call('click', { tabId, ref: ref('treeitem "app"') });
  assert.equal(await page('/shop', 'hits.splice(0).join()'), 'src,app');
  await page('/shop', 'scrollTo(0, document.querySelectorAll(".card")[1].offsetTop - 5); 1');
  await one.call('click', { tabId, ref: ref('clickable "Table') });
  assert.equal(await page('/shop', 'hits.splice(0).join()'), 'details');
  await one.call('click', { tabId, ref: ref('button "Press me"') });
  assert.equal(await page('/shop', 'hits.splice(0).join()'), 'again', 'drawn anew under the mouse');
});

test('references: every number is given once, also to many readers at a time', async () => {
  const tabs = await Promise.all([1, 2, 3, 4].map((n) => one.open(`/other?reader${n}`)));
  const heads = await Promise.all(Array.from({ length: 120 }, (_, i) => one.call('ax', { tabId: tabs[i % 4] })));
  const numbers = heads.map((text) => /s(\d+)e1 /.exec(text)[1]);
  assert.equal(new Set(numbers).size, 120);
});

test('click: a control that its own part fills can be used', async () => {
  const tabId = await one.open('/widgets');
  await one.call('click', { tabId, ref: await one.ref(tabId, 'tab "Prices"') });
  await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, 'radio "Express"'), value: 'true' }, { ref: await one.ref(tabId, 'switch "Night"'), value: 'true' }] });
  await one.call('click', { tabId, ref: await one.ref(tabId, 'option "Red"', { mode: 'full' }) });
  assert.deepEqual(JSON.parse(await page('/widgets', 'JSON.stringify(hits)')), ['tab', 'radio', 'switch', 'option']);
});

test('click: a card is clicked beside the button it holds', async () => {
  const tabId = await one.open('/card');
  await one.call('click', { tabId, ref: await one.ref(tabId, 'clickable "Trip to Omsk') });
  assert.equal(await page('/card', 'JSON.stringify([window.cardHits, window.bought])'), '[1,null]');
});

test('fields: text goes behind the old text, labels before values, passwords stay unread', async () => {
  const tabId = await one.open('/fields');
  for (const name of ['One', 'Two', 'Three']) await one.call('type', { tabId, ref: await one.ref(tabId, `"${name}"`), text: '!' });
  assert.equal(await page('/fields', 'JSON.stringify([one.value, two.value, three.innerText])'), '["Hello!","Hello!","Hello!"]');
  assert.match(await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Kids"'), value: '1' }] }), /= "1"/);
  assert.equal(await page('/fields', 'kids.value'), '2');
  const secret = await one.refused('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Secret"'), value: 'new' }] });
  assert.match(secret, /VALUE_NOT_APPLIED/);
  assert.doesNotMatch(secret, /hunter2/);
});

test('typing several lines into an editor makes paragraphs', async () => {
  const tabId = await one.open('/letter');
  await one.call('type', { tabId, ref: await one.ref(tabId, '"Letter"'), text: 'Dear Anna,\nthank you.\nBoris' });
  assert.equal(await page('/letter', 'editor.innerText.replace(/\\n+/g, "|")'), 'Dear Anna,|thank you.|Boris');
});

test('web components: slots, code and tables read as they look', async () => {
  const tabId = await one.open('/panel');
  const text = (await one.call('text', { tabId })).replace(/\n\n/g, '\n');
  assert.match(text, /Bank\nBalance: 120 EUR\nShown inside\nLoose words\ndef f\(\):\n {4}return 1\nprint\(f\(\)\)\nCity Temp\nOmsk -20\nOne bold word/);
  assert.doesNotMatch(text, /Order saved|error/);
  assert.match(await one.call('wait', { tabId, text: 'Order saved', timeoutMs: 300 }), /did not appear/);
  assert.match(await one.call('wait', { tabId, text: '.error', timeoutMs: 300 }), /did not appear/);
  assert.match(await one.call('wait', { tabId, text: 'Shown inside' }), /It appeared/);
});

test('text: drawings and formulas beside a web component', async () => {
  const text = await one.call('text', { tabId: await one.open('/icons') });
  assert.match(text, /3 new[\s\S]*Inbox[\s\S]*Chart label[\s\S]*x\s*=\s*2/);
  assert.doesNotMatch(text, /undefined|hint/);
});

test('web components: their text counts, closed ones can be filled', async () => {
  const tabId = await one.open('/component');
  assert.match(await one.call('wait', { tabId, text: 'Order saved inside', timeoutMs: 1000 }), /It appeared/);
  assert.match(await one.call('wait', { tabId, text: 'Order saved inside', gone: true, timeoutMs: 300 }), /still there/);
  assert.match(await one.call('text', { tabId }), /Plain words\n+Order saved inside/);
  await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Hidden"'), value: 'reached' }] });
  assert.equal(await page('/component', 'closedValue()'), 'reached');
});

test('a sent form is not sent again by a reload', async () => {
  const tabId = await one.open('/post');
  assert.match(await one.call('click', { tabId, ref: await one.ref(tabId, '"Send order"') }), /Page now: "Order"/);
  assert.match(await one.refused('navigate', { tabId, action: 'reload' }), /RELOAD_WOULD_RESEND[\s\S]*with url/);
  await one.call('navigate', { tabId, url: pages.base + '/post' });
  assert.match(await one.call('text', { tabId }), /Orders: 1/);
  await one.call('navigate', { tabId, action: 'reload' });
});

test('a sent form is remembered after a pause and a jump inside the page', async () => {
  const tabId = await one.open('/post?pause');
  await one.call('click', { tabId, ref: await one.ref(tabId, 'Send order') });
  await chrome.workerEval(chrome.extensionId, `chrome.debugger.detach({ tabId: ${tabId} }).then(() => chrome.debugger.onDetach.dispatch({ tabId: ${tabId} }, 'gone'))`);
  await sleep(200);
  await one.call('click', { tabId, ref: await one.ref(tabId, 'link "Terms"') });
  assert.match(await one.refused('navigate', { tabId, action: 'reload' }), /RELOAD_WOULD_RESEND/);
});

test('pages that no sent form brought can be reloaded', async () => {
  const tabId = await one.open('/search');
  const press = async (name) => one.call('click', { tabId, ref: await one.ref(tabId, `button "${name}"`) });
  await press('Search');
  assert.match(await one.call('navigate', { tabId, action: 'reload' }), /Found it/);
  await one.call('navigate', { tabId, url: pages.base + '/search' });
  await press('Order');
  assert.match(await one.call('navigate', { tabId, action: 'reload' }), /Thank you/);
  await one.call('navigate', { tabId, url: pages.base + '/search' });
  await press('Export');
  await one.call('navigate', { tabId, url: pages.base + '/found?after' });
  assert.match(await one.call('navigate', { tabId, action: 'reload' }), /Found it/);
});

test('the same address with a # is loaded afresh', async () => {
  const tabId = await one.open('/counted#/inbox');
  const count = async () => Number(/Load (\d+)/.exec(await one.call('text', { tabId }))[1]);
  const before = await count();
  await one.call('navigate', { tabId, url: pages.base + '/counted#/inbox' });
  assert.ok(await count() > before);
});

test('a server that needs long keeps its tab', async () => {
  const text = await one.call('open', { url: pages.base + '/other?patience' });
  assert.match(text, /still loading/);
  assert.match(await one.call('wait', { tabId: Number(/tab (\d+)/.exec(text)[1]), text: 'Other', timeoutMs: 40000 }), /It appeared/);
});

test('upload: a page that empties the field has taken the file', async () => {
  const tabId = await one.open('/widget-upload');
  const text = await one.call('upload', { tabId, files: ['a.txt'] });
  assert.match(text, /put a\.txt into the page[\s\S]*a\.txt uploaded[\s\S]*Note: the page took it/);
  const asks = await one.open('/ask-upload');
  assert.match(await one.call('upload', { tabId: asks, files: ['a.txt'], ref: await one.ref(asks, '"Attach"') }), /pressed s\d+e\d+ button "Attach", but no file is uploaded yet[\s\S]*confirm dialog/);
  await one.call('dialog', { tabId: asks });
  await sleep(300);
  await one.call('upload', { tabId: asks, files: ['a.txt'] });
  assert.equal(await page('/ask-upload', 'file.files.length'), 1);
  const sent = await one.open('/sent-upload');
  assert.match(await one.call('upload', { tabId: sent, files: ['a.txt'], ref: await one.ref(sent, '"Attach"') }), /put a\.txt into the page[\s\S]*alert dialog/);
  assert.doesNotMatch(await one.call('dialog', { tabId: sent }), /asks for a file/);
  assert.equal(await page('/sent-upload', 'sent'), 1);
  const other = await one.open('/attach');
  assert.match(await one.call('click', { tabId: other, ref: await one.ref(other, '"Attach"') }), /asks for a file/);
  await sleep(1200); // the frame beside it reloads meanwhile
  await one.call('upload', { tabId: other, files: ['b.txt'] });
  assert.equal(await page('/attach', 'got'), 'b.txt');
});

test('closing works where the debugger is not let in', async () => {
  const tabId = await one.open('/other?version');
  await chrome.workerEval(chrome.extensionId, `chrome.tabs.update(${tabId}, { url: 'chrome://version' }).then(() => 1)`);
  await sleep(500);
  assert.match(await one.call('close', { tabId }), /is closed/);
});

test('dialogs: a tab opened by the answer is named', async () => {
  const tabId = await one.open('/invoice');
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Invoice"') });
  const answer = await one.call('dialog', { tabId });
  const late = /New tab, yours/.test(answer) ? '' : await one.call('hover', { tabId, ref: await one.ref(tabId, '"Invoice"') });
  assert.match(answer + late, /New tab, yours: tab \d+/);
});

test('closing a page with unsaved input asks, and does not block the tab', async () => {
  const tabId = await one.open('/leave');
  await one.call('fill', { tabId, fields: [{ ref: await one.ref(tabId, '"Note"'), value: 'draft' }] });
  assert.match(await one.call('close', { tabId }), /still open[\s\S]*beforeunload dialog/);
  await one.call('dialog', { tabId, accept: false });
  assert.match(await one.call('ax', { tabId }), /value="draft"/);
  await one.call('close', { tabId });
  await one.call('dialog', { tabId }).catch(() => {});
  await sleep(300);
  assert.match(await one.refused('ax', { tabId }), /TAB_CLOSED/);
});

test('late: a tab or a file dialog that comes after the answer is not lost', async () => {
  const tabId = await one.open('/latetab?own');
  // On a busy computer the tab may be there before the answer.
  const asked = await one.call('click', { tabId, ref: await one.ref(tabId, '"Ask first"') });
  await chrome.waitTarget((info) => info.url.includes('/other?late'), 'the late tab');
  await sleep(400);
  const later = await one.call('click', { tabId, ref: await one.ref(tabId, '"Nothing"') });
  assert.equal((asked + later).match(/New tab, yours: tab \d+/g).length, 1);
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Late file"') });
  await sleep(500);
  assert.match(await one.call('click', { tabId, ref: await one.ref(tabId, '"Nothing"') }), /dispatched/);
  await one.call('click', { tabId, ref: await one.ref(tabId, '"Late file"'), expect: { text: 'never', timeoutMs: 700 } });
  assert.match(await one.call('upload', { tabId, files: ['a.txt'] }), /put a\.txt/);
  assert.equal(await page('/latetab?own', '[...file.files].map((item) => item.name).join()'), 'a.txt');
});

test('frames: one from another site inside one of the same site', async () => {
  const tabId = await one.open('/nested');
  await one.call('wait', { tabId, text: 'Inner words' });
  await sleep(300);
  const outline = await one.call('ax', { tabId });
  assert.match(outline, /button "Inner button"/);
  await one.call('click', { tabId, ref: /(s\d+e\d+) button "Inner button"/.exec(outline)[1] });
  assert.equal(await page('/inner?deep', 'hits'), 1);
});

test('site lists: closed frames, jumps, history and pictures', async () => {
  const careful = agent('frames', { blockedSites: ['localhost'] });
  const openAs = async (url) => Number(/tab (\d+)/.exec(await careful.call('open', { url: pages.base + url }))[1]);
  const tabId = await openAs('/frames?closed');
  await sleep(500);
  const outline = await careful.call('ax', { tabId });
  assert.equal(outline.match(/Inner button/g).length, 1, 'only the frame of the open site');
  assert.match(outline, /could not be read: the user closed localhost/);
  assert.equal((await careful.call('text', { tabId })).match(/Inner words/g).length, 1);
  assert.match(await careful.refused('shot', { tabId, fullPage: true }), /SITE_BLOCKED/);
  assert.match(await careful.call('shot', { tabId }), /Screenshot of/, 'the closed frame is further down');
  const jump = await openAs('/bankjump');
  const text = await careful.call('click', { tabId: jump, ref: await careful.ref(jump, '"Sign in"'), expect: { text: 'Winter', timeoutMs: 4000 } });
  assert.match(text, /^dispatched[\s\S]*the user closed localhost/);
  assert.doesNotMatch(text, /Winter"|Article/);
  const reader = agent('reader', { readOnlySites: ['localhost'] });
  const mixed = Number(/tab (\d+)/.exec(await reader.call('open', { url: pages.base + '/frames?readonly' }))[1]);
  await reader.call('wait', { tabId: mixed, text: 'Inner words' });
  await sleep(500);
  const refs = [...(await reader.call('ax', { tabId: mixed })).matchAll(/(s\d+e\d+) button "Inner button"/g)].map((match) => match[1]);
  assert.equal(refs.length, 2);
  await reader.call('click', { tabId: mixed, ref: refs[0] });
  assert.match(await reader.refused('click', { tabId: mixed, ref: refs[1] }), /SITE_READ_ONLY/);
});

test('site lists: a hidden frame does not spoil the picture', async () => {
  const careful = agent('photographer', { blockedSites: ['localhost'] });
  const tabId = Number(/tab (\d+)/.exec(await careful.call('open', { url: pages.base + '/hidden-frame' }))[1]);
  await sleep(500);
  assert.match(await careful.call('shot', { tabId }), /Screenshot of/);
});

test('site lists: the keyboard does not get into a read-only frame', async () => {
  const reader = agent('keyboard', { readOnlySites: ['b.company.localhost'] });
  const tabId = Number(/tab (\d+)/.exec(await reader.call('open', { url: pages.company + '/holder' }))[1]);
  await reader.call('wait', { tabId, selector: 'iframe' });
  await sleep(500);
  await reader.call('click', { tabId, ref: await reader.ref(tabId, '"First"') });
  await reader.call('key', { tabId, keys: 'TAB' });
  assert.match(await reader.refused('type', { tabId, text: '500' }), /SITE_READ_ONLY/);
  await reader.call('click', { tabId, ref: await reader.ref(tabId, '"First"') });
  assert.match(await reader.refused('key', { tabId, keys: 'TAB,5' }), /SITE_READ_ONLY|UNCERTAIN/);
  assert.equal(await page('/holder', 'sent'), '');
});

test('site lists: the keyboard does not get into a closed frame', async () => {
  for (const [name, blockedSites, base, url, keys] of [['shut', ['b.company.localhost'], pages.company, '/holder?shut', 'TAB,5,0'], ['apart', ['localhost'], pages.base, '/frames?apart', 'TAB,5']]) {
    const careful = agent(name, { blockedSites });
    const tabId = Number(/tab (\d+)/.exec(await careful.call('open', { url: base + url }))[1]);
    await sleep(700);
    await chrome.pageEval(url, "document.querySelector('iframe:last-of-type').focus(); 1");
    assert.match(await careful.refused('key', { tabId, keys: '5' }), /SITE_BLOCKED/, name);
    assert.match(await careful.refused('type', { tabId, text: '5' }), /SITE_BLOCKED/, name);
    if (name === 'shut') { await careful.call('click', { tabId, ref: await careful.ref(tabId, '"First"') }); assert.match(await careful.refused('key', { tabId, keys }), /SITE_BLOCKED|UNCERTAIN/); assert.equal(await page(url, 'sent'), ''); }
  }
});

test('site lists: typing stops where the focus moves into a closed frame', async () => {
  for (const rule of [{ blockedSites: ['b.company.localhost'] }, { readOnlySites: ['b.company.localhost'] }]) {
    const [name] = Object.keys(rule);
    const careful = agent(`typist-${name}`, rule);
    const url = `/holder-code?${name}`;
    const tabId = Number(/tab (\d+)/.exec(await careful.call('open', { url: pages.company + url }))[1]);
    await sleep(700);
    const text = await careful.refused('type', { tabId, ref: await careful.ref(tabId, '"Card"'), text: '1234567' });
    assert.match(text, /SITE_(BLOCKED|READ_ONLY)[\s\S]*typed before: 4 of 7/);
    assert.equal(await page(url, 'sent'), '');
  }
});

test('site lists: other spellings of a site are the same site', async () => {
  for (const blockedSites of ['127.0.0.1', ['http://127.0.0.1/any'], ['127.0.0.1.']]) assert.match(await agent('spelling', { blockedSites }).refused('open', { url: pages.base + '/form' }), /SITE_BLOCKED/);
  assert.match(await agent('cyrillic', { blockedSites: ['пример.рф'] }).refused('open', { url: 'http://www.пример.рф/' }), /SITE_BLOCKED/);
});

test('site lists: a closed site stays closed behind a redirect', async () => {
  const careful = agent('redirected', { blockedSites: ['localhost'] });
  const text = await careful.refused('open', { url: `${pages.base}/redirect?to=${encodeURIComponent(pages.other + '/article?secret')}` });
  assert.match(text, /SITE_BLOCKED/);
  assert.doesNotMatch(text, /Winter|Article/);
  assert.equal((await chrome.targets((info) => info.url.includes('secret'))).length, 0, 'the tab is closed');
});

test('site lists: closed and read-only sites', async () => {
  const careful = agent('careful', { blockedSites: ['127.0.0.1'], readOnlySites: ['localhost'] });
  assert.match(await careful.refused('open', { url: pages.base + '/form' }), /SITE_BLOCKED/);
  assert.match(await careful.call('tabs'), /closed to agents/);
  const text = await careful.call('open', { url: pages.other + '/clicks?refused' });
  const tabId = Number(/tab (\d+)/.exec(text)[1]);
  const ref = await careful.ref(tabId, '"First"');
  assert.match(await careful.refused('click', { tabId, ref }), /SITE_READ_ONLY/);
});

await alone('Cancel on the debugging bar stops the agent', async () => {
  const tabId = await one.open('/form?stop');
  const ref = await one.ref(tabId, '"Name"');
  await chrome.workerEval(chrome.extensionId, `chrome.debugger.onDetach.dispatch ? (chrome.debugger.onDetach.dispatch({ tabId: ${tabId} }, 'canceled_by_user'), 1) : 0`);
  await sleep(200);
  assert.match(await one.refused('fill', { tabId, fields: [{ ref, value: 'x' }] }), /STOPPED_BY_USER|NOT_CLAIMED/);
  assert.match(await one.refused('text', { tabId }), /STOPPED_BY_USER/);
  assert.match(await one.refused('open', { url: pages.base + '/other' }), /STOPPED_BY_USER/);
  await one.call('claim', { tabId });
  assert.match(await one.call('text', { tabId }), /Order/);
  assert.equal(await page('/form?stop', `document.getElementById('name').value`), '');
});

await alone('a stop outlives the closed tab', async () => {
  const stopped = agent('stopped');
  const tabId = await stopped.open('/other?stopped');
  await chrome.workerEval(chrome.extensionId, `chrome.debugger.onDetach.dispatch({ tabId: ${tabId} }, 'canceled_by_user')`);
  await sleep(200);
  await chrome.workerEval(chrome.extensionId, `chrome.tabs.remove(${tabId}).then(() => 1)`);
  await sleep(200);
  assert.match(await stopped.refused('open', { url: pages.base + '/other' }), /STOPPED_BY_USER[\s\S]*"resume": true/);
  assert.match(await stopped.call('open', { url: pages.base + '/other', resume: true }), /Opened/);
  assert.match(await stopped.call('open', { url: pages.base + '/other' }), /Opened/, 'and then it is over');
});

await alone('an unloaded tab is loaded once', async () => {
  const waker = agent('waker');
  const tabId = await waker.open('/other?unloaded');
  await chrome.workerEval(chrome.extensionId, `chrome.debugger.detach({ tabId: ${tabId} }).catch(() => 0).then(() => chrome.tabs.discard(${tabId})).then(() => 1)`);
  await sleep(300);
  const text = await waker.call('navigate', { tabId, url: pages.base + '/magic' });
  assert.match(text, /Welcome in/);
  assert.match(text, /Page now: "Magic"/);
  // An order is not repeated either, whatever Chrome keeps of the page.
  for (const url of ['/post?unloaded', '/post?nostore']) {
    const order = await waker.open(url);
    await waker.call('click', { tabId: order, ref: await waker.ref(order, 'Send order') });
    const count = await page(url, "document.querySelector('p').textContent");
    await chrome.workerEval(chrome.extensionId, `chrome.debugger.detach({ tabId: ${order} }).then(() => { chrome.debugger.onDetach.dispatch({ tabId: ${order} }, 'gone'); return chrome.tabs.discard(${order}); }).then(() => 1)`);
    await sleep(300);
    assert.match(await waker.refused('navigate', { tabId: order, action: 'reload' }), /RELOAD_WOULD_RESEND/, url);
    assert.match(await waker.refused('navigate', { tabId: order, action: 'back' }), /TAB_UNLOADED/);
    const now = await waker.call('navigate', { tabId: order, url: pages.base + url });
    assert.match(now, new RegExp(count), 'the server got nothing new');
    assert.match(await waker.call('navigate', { tabId: order, action: 'reload' }), new RegExp(count));
  }
  // A page that sends a form by itself, opened in an unloaded tab.
  const gate = await waker.open('/other?gate');
  await chrome.workerEval(chrome.extensionId, `chrome.debugger.detach({ tabId: ${gate} }).then(() => { chrome.debugger.onDetach.dispatch({ tabId: ${gate} }, 'gone'); return chrome.tabs.discard(${gate}); }).then(() => 1)`);
  await sleep(300);
  assert.match(await waker.call('navigate', { tabId: gate, url: pages.base + '/gate' }), /Orders: 1/);
  assert.match(await waker.refused('navigate', { tabId: gate, action: 'reload' }), /RELOAD_WOULD_RESEND/);
  // Chrome's own pages keep the debugger out, but a tab must not be lost there.
  const lost = await waker.open('/other?lost');
  await chrome.workerEval(chrome.extensionId, `chrome.tabs.update(${lost}, { url: 'chrome://version' }).then(() => 1)`);
  await sleep(500);
  assert.match(await waker.refused('navigate', { tabId: lost, url: pages.base + '/export' }), /NAVIGATION_FAILED[\s\S]*may be a download/);
  assert.match(await waker.call('navigate', { tabId: lost, url: pages.base + '/article?found' }), /Winter/);
});

await alone('the user\'s tab stayed active and the log holds no page content', async () => {
  assert.equal(await activeTab(), userTab);
  const log = fs.readFileSync(logFile('dev'), 'utf8').split('\n').slice(-400).join('\n');
  assert.match(log, /"op":"fill"/);
  assert.doesNotMatch(log, /Анна|test-only|127\.0\.0\.1|Order/);
});

await alone('Chrome may stop the extension in the middle of any call: reading goes on, and no click is made twice', async () => {
  const steady = agent('steady'); // the user has stopped "one" by now
  const tabId = await steady.open('/clicks?stopped');
  const from = new Date().toISOString();
  const during = async (call, ms) => { const running = call(); running.catch(() => {}); await sleep(ms); await chrome.stopWorker(chrome.extensionId); return running; };
  for (const ms of [0, 30, 90, 200]) assert.match(await during(() => steady.call('ax', { tabId }), ms), /"First"/, `stopped after ${ms} ms`);
  let done = 0; let doubtful = 0;
  for (const ms of [0, 40, 120, 250, 500]) {
    const ref = await steady.ref(tabId, '"First"');
    try { await during(() => steady.call('click', { tabId, ref }), ms); done += 1; }
    catch (error) { assert.match(error.message, /^UNCERTAIN/); doubtful += 1; }
  }
  const hits = await page('/clicks?stopped', 'hits.first || 0');
  assert.ok(hits >= done && hits <= done + doubtful, JSON.stringify({ hits, done, doubtful }));
  const fresh = fs.readFileSync(logFile('dev'), 'utf8').split('\n').filter((line) => line.includes('"event":"extension"') && line.includes('"fresh":true') && JSON.parse(line).time > from);
  assert.ok(fresh.length >= 6, `the log tells it: ${fresh.length}`);
});

await alone('a stopped extension leaves no debugger behind, and a crashed one comes back', async () => {
  const steady = agent('steady');
  const tabId = await steady.open('/clicks?crashed');
  const attached = () => chrome.workerEval(chrome.extensionId, `chrome.debugger.getTargets().then((all) => all.some((one) => one.tabId === ${tabId} && one.attached))`);
  assert.equal(await attached(), true);
  await chrome.stopWorker(chrome.extensionId);
  let left = true;
  for (let i = 0; i < 40 && left; i += 1) { await sleep(200); left = await attached().catch(() => true); }
  assert.equal(left, false, 'the bar over the page has gone');
  assert.match(await steady.call('ax', { tabId }), /"First"/);
  await chrome.crashExtension(chrome.extensionId);
  await sleep(500);
  assert.match(await steady.call('ax', { tabId }), /"First"/, 'back by itself');
});

await alone('a question of the page can be answered after Chrome has stopped the extension', async () => {
  const steady = agent('steady');
  const tabId = await steady.open('/dialogs?stopped');
  const asked = async () => { assert.match(await steady.call('click', { tabId, ref: await steady.ref(tabId, '"Confirm"') }), /Delete it\?/); await chrome.stopWorker(chrome.extensionId); await sleep(1500); };
  await asked();
  const from = Date.now();
  assert.match(await steady.refused('ax', { tabId }), /DIALOG_OPEN.*Delete it/);
  await steady.call('dialog', { tabId });
  assert.ok(Date.now() - from < 9000, `${Date.now() - from} ms`);
  assert.equal(await page('/dialogs?stopped', 'answer'), true);
  assert.match(await steady.call('ax', { tabId }), /"Confirm"/, 'and the work goes on');
  // Now the user answers it, and nothing of it is left behind.
  const own = (await chrome.targets((one) => one.url.includes('/dialogs?stopped')))[0].targetId;
  await chrome.cdp('Page.enable', {}, await chrome.session(own));
  await asked();
  await chrome.cdp('Page.handleJavaScriptDialog', { accept: false }, await chrome.session(own));
  assert.match(await steady.call('ax', { tabId }), /"Confirm"/);
  const notes = await chrome.workerEval(chrome.extensionId, "chrome.storage.session.get(null).then((all) => Object.keys(all).filter((key) => key.startsWith('dialog ')))");
  assert.deepEqual(notes, []);
});

await alone('the installer can reload the extension and sees that it happened', async () => {
  await chrome.developerMode();
  const before = (await broker.versions()).extension.loadedAt;
  assert.equal((await askAcrossVersions('overview', PIPE)).ok, true);
  const asked = Date.now();
  assert.equal((await askAcrossVersions('extension.reload', PIPE)).ok, true);
  let loadedAt = 0;
  for (let i = 0; i < 60 && !(loadedAt > asked); i += 1) { await sleep(300); broker.drop(); loadedAt = await broker.versions().then(({ extension }) => extension.loadedAt, () => 0); }
  assert.ok(before > 0 && loadedAt > asked, `loaded at ${before}, then at ${loadedAt}`);
});

broker.close();
const { profileRemoved } = await chrome.close();
pages.close();
fs.rmSync(workspace, { recursive: true, force: true });
const failed = results.filter((item) => !item.ok).length;
console.log(`\n${results.length - failed} of ${results.length} passed in ${chrome.version}, ${visible ? 'visible' : 'hidden'}; profile removed: ${profileRemoved}`);
process.exit(failed ? 1 : 0);
