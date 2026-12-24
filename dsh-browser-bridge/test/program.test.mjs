// The tool browser_run without a browser: the sandbox, the reading of programs, the
// choice of an element, and that every refusal comes with help.
//
//   node --test test/program.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { choose, chooseFields, plain } from '../extension/src/targets.js';
import { createEngine } from '../plugin/program/engine.mjs';
import { createPageMemory } from '../plugin/program/pages.mjs';
import { explain, HINTS } from '../plugin/program/hints.mjs';
import { prepare } from '../plugin/program/parse.mjs';
import { createProgramRunner } from '../plugin/program/run.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engine = createEngine('globalThis.say = (x) => __print(String(x)); globalThis.ask = async (op) => __call(op, "null"); globalThis.rest = (ms) => __pause(ms);');
after(() => engine.close());

async function go(code, { owner = 'a', timeoutMs = 4000, signal, call = async () => 'ok' } = {}) {
  const said = [];
  const result = await engine.run(owner, { source: prepare(code).source, timeoutMs, signal, call, print: (text) => said.push(text) });
  return { ...result, said };
}

test('sandbox: no files, no network, no processes, no modules', async () => {
  const names = ['process', 'require', 'module', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Buffer', 'Deno', 'Bun', 'navigator', 'WebAssembly', 'Worker', 'importScripts', 'std', 'os', 'chrome', 'localStorage'];
  const { said } = await go(`say(${JSON.stringify(names)}.filter((name) => typeof globalThis[name] !== "undefined").join(" ") || "nothing")`);
  assert.deepEqual(said, ['nothing']);
  for (const name of ['fs', 'node:fs', './worker.mjs', 'http://127.0.0.1/']) assert.match((await go(`try { await import(${JSON.stringify(name)}); say("in"); } catch (error) { say("out: " + error.message); }`)).said[0], /^out: /);
  // Code made from text stays inside as well.
  assert.deepEqual((await go('say(typeof Function("return this")().process); say(typeof (0, eval)("this").require)')).said, ['undefined', 'undefined']);
});

test('sandbox: variables stay for the next program of the same agent only', async () => {
  await go('const kept = 1; let { inner } = { inner: 2 }; function both() { return kept + inner; } class Box {}', { owner: 'keeps' });
  assert.deepEqual((await go('const kept = 5; say(both() + " " + typeof Box)', { owner: 'keeps' })).said, ['7 function']);
  assert.deepEqual((await go('say(typeof kept)', { owner: 'other' })).said, ['undefined']);
});

test('sandbox: endless, greedy and stuck programs end, and the variables survive', async () => {
  await go('var mine = "here"', { owner: 'long' });
  assert.equal((await go('while (true) {}', { owner: 'long', timeoutMs: 300 })).error.kind, 'time');
  assert.equal((await go('await new Promise(() => {})', { owner: 'long' })).error.kind, 'stuck');
  assert.match((await go('const all = []; while (true) all.push(new Array(1e5).fill(1))', { owner: 'long' })).error.message, /out of memory/);
  assert.equal((await go('const deeper = () => deeper(); deeper()', { owner: 'long' })).error.name, 'RangeError');
  const stop = new AbortController(); setTimeout(() => stop.abort(), 100);
  assert.equal((await go('while (true) {}', { owner: 'long', signal: stop.signal })).error.kind, 'stopped');
  assert.deepEqual((await go('say(mine)', { owner: 'long' })).said, ['here']);
});

test('sandbox: a program that was cut off never goes on', async () => {
  let pressed = 0;
  const call = async () => { pressed += 1; await new Promise((done) => setTimeout(done, 60)); return 'ok'; };
  assert.equal((await go('for (;;) await ask("press")', { owner: 'cut', timeoutMs: 150, call })).error.kind, 'time');
  const before = pressed;
  await go('await rest(300)', { owner: 'cut' });
  assert.equal(pressed, before);
});

test('sandbox: steps without await are seen through and counted', async () => {
  const { said, floating } = await go('const later = async () => { await ask("one"); await ask("two"); say("both") }; later()', { owner: 'float' });
  assert.deepEqual([said, floating], [['both'], 1]);
});

test('programs: a step gets its await, a mistake its line', () => {
  assert.match(prepare('for (const id of ids) tab.click({ row: id });').source, /await tab\.click/);
  const became = (code) => prepare(code).source.slice('(async () => { '.length, -'\n})()'.length);
  assert.equal(became('const r = tab.look()'), 'void (r = (await tab.look()));');
  assert.equal(became('const t = await browser.tabs()[0]'), 'void (t = await (await browser.tabs())[0]);');
  assert.equal(became('inspect(browser.tabs()[0].text().length)'), 'inspect((await (await browser.tabs())[0].text()).length)');
  // Those who know what a Promise is are left alone, and so is a function that is not async.
  for (const code of ['tab.look().then(show)', 'await Promise.all([a.text(), b.text()])', 'list.map((t) => t.text().length)', 'inspect(await tab.look())']) assert.equal(became(code), code);
  const says = (code, words) => assert.throws(() => prepare(code), (error) => words.every((word) => error.message.includes(word)) || assert.fail(error.message));
  says('const a = 1;\nconst b = [1, 2;', ['line 2', '^']);
  says('list.forEach(async (x) => { await tab.click(x); })', ['forEach', 'for (const one of list)']);
  says('list.map((x) => await tab.click(x))', ['async']);
  says('import fs from "fs"', ['no modules']);
  says('const browser = 1', ['another name']);
  says('  ', ['empty']);
});

// --- the choice of an element ---

let node = 0;
const row = (cells, ...buttons) => buttons.map((name) => ({ role: 'button', axRole: 'button', name, backendNodeId: (node += 1), row: cells.join(' '), inRow: { parts: cells, labels: buttons.filter((one) => one !== name) } }));
const memory = (known) => ({ whole: new Set(known.flatMap((entry) => [plain(entry.name), ...entry.inRow.parts.map(plain)])), known, looked: null, acted: true });
const pressed = (now, target, known = now) => { try { const { entry } = choose(now, target, memory(known)); return `${entry.name} ${entry.inRow.parts[0]}`; } catch (error) { return error.code; } };

test('element: whole words, and never the longer neighbour', () => {
  const people = [...row(['Anna Berg'], 'Invite'), ...row(['Anna Berg-Lind'], 'Invite'), ...row(['R-20', 'Kazan'], 'Invite'), ...row(['R-201', 'Omsk'], 'Invite'), ...row(['Nord GmbH'], 'Invite'), ...row(['Nord GmbH & Co KG'], 'Invite')];
  assert.equal(pressed(people, { name: 'Invite', row: 'Anna Berg' }), 'Invite Anna Berg');
  assert.equal(pressed(people, { name: 'Invite', row: 'R-20' }), 'Invite R-20');
  assert.equal(pressed(people, { name: 'Invite', row: 'R-20 Kazan' }), 'Invite R-20');
  for (const gone of [0, 2, 4]) assert.equal(pressed(people.filter((_, i) => i !== gone), { name: 'Invite', row: people[gone].inRow.parts[0] }, people), 'NOT_FOUND');
  const both = row(['R-1'], 'Approve', 'Approve all');
  assert.equal(pressed(both, { name: 'Approve', row: 'R-1' }), 'Approve R-1');
  assert.equal(pressed([both[1]], { name: 'Approve', row: 'R-1' }, both), 'NOT_FOUND');
  assert.equal(pressed([...row(['x'], '−')], { name: '+', row: 'x' }, [...row(['x'], '+')]), 'NOT_FOUND');
  assert.equal(pressed(people, { name: 'Invite' }), 'SEVERAL');
});

test('element: a row that has become another one is not pressed', () => {
  const then = row(['B-30', 'Nord', '128.01 EUR', 'overdue'], 'Remind');
  const ticked = row(['B-30', 'Nord', '131.55 EUR', 'overdue'], 'Remind');
  const paid = row(['B-30', 'Nord', '131.55 EUR', 'paid'], 'Remind');
  assert.equal(pressed(ticked, { name: 'Remind', row: 'B-30' }, then), 'Remind B-30');
  assert.equal(pressed(paid, { name: 'Remind', row: 'B-30' }, then), 'ROW_CHANGED');
  assert.equal(pressed(paid, { name: 'Remind', row: ['B-30', 'overdue'] }, then), 'NOT_FOUND');
  assert.equal(pressed(paid, { name: 'Remind', row: ['B-30', 'paid'] }, then), 'Remind B-30');
});

test('element: another page says nothing about the rows of this one', () => {
  const list = row(['T-3', 'Printer offline', 'solved'], 'Close'); const page = row(['T-3', 'Room 2', 'Closed by nobody'], 'Close');
  assert.equal(pressed(page, { name: 'Close', row: 'T-3' }, list), 'ROW_CHANGED');
  assert.equal(choose(page, { name: 'Close', row: 'T-3' }, { ...memory(list), elsewhere: true }).entry, page[0]);
});

test('element: two links to the same page are one, to different pages they are not', () => {
  const link = (href) => ({ role: 'link', name: 'Tarn Classic', href, backendNodeId: (node += 1), row: '', inRow: null });
  const one = [link('/p/7'), link('/p/7')]; const none = { whole: new Set(), known: null, looked: null, acted: true };
  assert.equal(choose(one, { name: 'Tarn Classic' }, none).entry, one[0]);
  assert.throws(() => choose([link('/p/7'), link('/p/8')], { name: 'Tarn Classic' }, none), { code: 'SEVERAL' });
});

test('element: what is not there is answered with what is', () => {
  const says = (entries, target) => { try { choose(entries, target, memory(entries)); } catch (error) { return explain(error, { op: 'click', target }).message; } return assert.fail('found'); };
  const rows = [...row(['LT-1', 'Fjell'], 'Edit', 'In use'), ...row(['LT-2', 'Fjell'], 'Edit', 'In use')];
  assert.match(says(rows, { role: 'link', name: 'In use', row: 'LT-2' }), /That row has now: button "In use" .*If you mean that one: tab\.click\(\{role: "button", name: "In use", row: "LT-2"\}\)/);
  assert.match(says(rows, { role: 'button', name: 'Delete' }), /no button "Delete" on the page\. With the role button there are: "Edit", "In use"\. Nothing was pressed/);
  assert.match(says(rows, { role: 'tab', name: 'Done' }), /Nothing there has the role tab/);
});

test('fields: by their whole label, all of them or none', () => {
  const field = (name) => ({ role: 'textbox', name, backendNodeId: (node += 1), inRow: null });
  const form = [field('Company name'), field('E-mail *')];
  assert.equal(chooseFields(form, [{ name: 'E-mail' }])[0].name, 'E-mail *');
  assert.throws(() => chooseFields(form, [{ name: 'E-mail' }, { name: 'Name' }]), /there is no field "Name"; nothing was filled in\. Fields: "Company name", "E-mail \*"/);
});

// --- what the agent reads ---

test('every refusal of the bridge has a hint for programs, and none speaks of other tools', () => {
  const files = [...fs.readdirSync(path.join(root, 'extension/src'), { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => path.join('extension/src', name)), 'plugin/broker.mjs', 'plugin/index.js', 'plugin/program/run.mjs', 'host/native-host.mjs'];
  const codes = new Set(files.flatMap((file) => [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(/(?:BridgeError\(|BridgeFailure\(\{ ?code: |refused: |code: )'([A-Z][A-Z_]+)'/g)].map((found) => found[1])));
  assert.ok(codes.size > 40, `only ${codes.size} codes were found`);
  assert.deepEqual([...codes].filter((code) => !HINTS[code]), []);
  for (const code of Object.keys(HINTS)) {
    const { message } = explain({ code, message: 'x', next: 'Use browser_ax.' }, { op: 'click', target: { name: 'Save' } });
    assert.ok(message.length > 5 && !/browser_[a-z]/.test(message), `${code}: ${message}`);
  }
});

test('a hint never offers a press that the agent did not mean', () => {
  const near = (fits) => explain({ code: 'NOT_FOUND', message: 'x', data: { near: [{ role: 'button', name: 'Ship order', row: 'Order 4119', fits }] } }, { op: 'click', target: { role: 'button', name: 'Mark as shipped', row: '4119' } }).message;
  assert.match(near(true), /tab\.click\(\{role: "button", name: "Ship order", row: "4119"\}\)/);
  assert.doesNotMatch(near(false), /tab\.click/);
});

test('the functions named in the help are there, and its example runs', async () => {
  const help = fs.readFileSync(path.join(root, 'plugin/program/help.txt'), 'utf8');
  const asked = [];
  const broker = { request: async ({ op, args }) => { asked.push([op, args.target?.row]); return op === 'open' ? { tabId: 1, url: 'https://example.com/', title: 'x' } : op === 'look' ? { items: [], url: 'https://example.com/' } : { after: {}, expectation: 'met' }; } };
  const programs = await createProgramRunner({ broker, policy: {}, ownerOf: () => ({ id: 'h', name: 'h' }), deadlineFor: () => 1000, filesOf: async (files) => files, savePicture: async () => ({}), statusText: async () => 'fine' });
  try {
    const run = async (code) => { try { return (await programs.run({ code }, {})).text; } catch (error) { return `!! ${error.message}`; } };
    const names = [...new Set([...help.matchAll(/\b(tab|browser)\.(\w+)\(/g)].map((found) => `${found[1]}.${found[2]}`))].concat(['back', 'forward', 'reload', 'close'].map((name) => `tab.${name}`));
    assert.ok(names.length > 18);
    assert.equal(await run(`const tab = await browser.open("https://example.com"); inspect(${JSON.stringify(names)}.filter((name) => { const [of, fn] = name.split("."); try { return typeof (of === "tab" ? tab : browser)[fn] !== "function"; } catch { return true; } }).length)`).then((text) => /\n0\n/.test(text)), true);
    const [, example] = /^Example: (.+)$/m.exec(help);
    assert.doesNotMatch(await run(example), /^!!/);
    assert.deepEqual(asked.filter(([op]) => op === 'click').map(([, words]) => words), [['M-7', 'ready'], ['M-12', 'ready']]);
    const twice = 'for (let i = 0; i < 2; i++) { await tab.fill({ Name: "Eva" }); await tab.click({ name: "Save" }); }';
    assert.match(await run(twice), /REPEATED.*"Eva"[\s\S]*4\. click "Save": not done, REPEATED/);
    assert.doesNotMatch(await run(twice.replace('"Save" }', '"Save" }, { again: true }')), /^!!/);
    // The same state for two records is no second attempt, nor the same town for two people.
    assert.doesNotMatch(await run('for (const id of ["A", "B"]) { await tab.click({ name: "Edit", row: id }); await tab.fill({ Name: "Done" }); await tab.click({ name: "Save" }); }'), /^!!/);
    assert.doesNotMatch(await run('for (const id of ["A", "B"]) { await tab.goto("https://shop.example/" + id); await tab.fill({ Name: "Done" }); await tab.click({ name: "Save" }); }'), /^!!/);
    assert.doesNotMatch(await run('for (const name of ["A", "B"]) { await tab.fill({ Name: name }); await tab.click({ name: "Next" }); await tab.fill({ City: "Omsk", News: true }); await tab.click({ name: "Save" }); }'), /^!!/);
    assert.match(await run('await tab.press("ENTER")'), /NO_FUNCTION.*tab\.key\("ENTER"\)[\s\S]*line 1/);
    assert.match(await run('inspect(tab.look().split("\\n").length)'), /\n\d+\n/);
    assert.match(await run('const lines = () => tab.look().split("\\n"); lines()'), /NO_AWAIT.*put await before tab\.look/);
    assert.match(await run('inspect(browser.tab().id === tab.id)'), /\ntrue\n/);
    assert.match(await run('inspect(tab.url())'), /url is a value, not a function: write \.url without brackets/);
    assert.match(await run('fetch("x")'), /There is no fetch here/);
    assert.match(await run('tab.id + 1'), /inspect\(tab\.id \+ 1\)/);
  } finally { programs.close(); }
});

test('a page printed again shows what changed, and nothing that was not seen is left out', () => {
  const pages = createPageMemory(); const page = { tab: 1, kind: 'look' };
  const rows = Array.from({ length: 30 }, (_, i) => `button "Send"  (in "Order ${4100 + i} open")`);
  const show = (lines, more = {}) => pages.show('a', { ...page, text: lines.join('\n'), ...more });
  assert.equal(show(rows), rows.join('\n'));
  assert.equal(show(rows), 'The page is as you saw it last (30 lines).');
  assert.equal(show(rows), rows.join('\n'), 'printed once more, it is wanted');
  const next = rows.map((row, i) => (i === 2 ? 'text "Order 4102 sent"' : row));
  assert.equal(show(next), 'Only what changed since you saw this page last; 29 lines are as before:\n- button "Send"  (in "Order 4102 open")\n+ text "Order 4102 sent"');
  assert.match(show([...next].reverse()), /only in another order/);
  assert.equal(show(next, { whole: true }), next.join('\n'));
  // Two buttons that look the same are two lines, and one of them may go.
  assert.match(show([...next, next[0]]), /30 lines are as before[\s\S]*\n\+ button "Send" {2}\(in "Order 4100 open"\)$/);
  assert.equal(show(rows.map((row) => `${row} x`)), rows.map((row) => `${row} x`).join('\n'), 'another page comes whole');
  assert.equal(pages.show('b', { ...page, text: rows.join('\n') }), rows.join('\n'), 'another agent has seen nothing');
  const turn = (i) => rows.map((row, n) => (n === i % 30 ? `${row} ${i}` : row));
  show(rows, { whole: true });
  for (let i = 0; i < 12; i += 1) assert.match(show(turn(i)), /^Only what changed/);
  assert.equal(show(turn(12)), turn(12).join('\n'), 'once in a while the whole page');
  pages.forget('a');
  assert.equal(show(rows), rows.join('\n'));
});
