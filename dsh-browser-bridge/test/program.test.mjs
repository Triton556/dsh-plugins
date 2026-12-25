// The tool browser_run without a browser: the sandbox, the reading of programs, the
// choice of an element, and that every refusal comes with help.
//
//   node --test test/program.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { choose, chooseFields, learn, nothingSeen } from '../extension/src/targets.js';
import { wordRules } from '../extension/src/words.js';
import { createAttempts } from '../plugin/program/attempts.mjs';
import { createEngine } from '../plugin/program/engine.mjs';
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

test('sandbox: a var in a block lasts, as it does in JavaScript', async () => {
  const say = async (code) => (await go(code, { owner: 'blocks' })).said;
  assert.deepEqual(await say('if (true) { var tab = "a"; } else { var tab = "b", left; } for (var i = 0, n = 2; i < n; i += 1) var last = i; for (var [k, v] of [["x", 1]]) {} try { var { deep } = { deep: 3 } } catch {} say([tab, left, i, last, k, v, deep])'), ['a,,2,1,x,1,3']);
  assert.deepEqual(await say('say([tab, typeof left, i, last, k, v, deep])'), ['a,undefined,2,1,x,1,3']);
  // Declared once more without a value it keeps the one it has; in a function it stays inside.
  assert.deepEqual(await say('{ var tab; } const inside = () => { var tab = "mine"; if (tab) { var hidden = 1; } return tab; }; say([tab, inside(), typeof hidden])'), ['a,mine,undefined']);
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

test('sandbox: a program that was stopped takes nothing from the next ones', async () => {
  const stop = new AbortController(); setTimeout(() => stop.abort(), 100);
  await go('var mine = 1; await rest(5000)', { owner: 'timer', timeoutMs: 600, signal: stop.signal });
  // The limit of the first program would run out in the middle of this one.
  assert.deepEqual((await go('await rest(3600); say(mine)', { owner: 'timer', timeoutMs: 5000 })).said, ['1']);
});

test('sandbox: after an error nothing new begins, also not beside it', async () => {
  const pressed = [];
  const call = async (op) => { pressed.push(op); await new Promise((done) => setTimeout(done, 20)); return op; };
  const { error, floating } = await go('const send = async (list) => { for (const one of list) { await ask(one); if (one === "a2") throw new Error("no"); } }; await Promise.all([send(["a1", "a2", "a3"]), send(["b1", "b2", "b3", "b4", "b5"])])', { owner: 'beside', call });
  assert.deepEqual([error.message, floating], ['no', 0]);
  const before = pressed.length;
  await go('await rest(200)', { owner: 'beside', call });
  assert.equal(pressed.length, before);
  assert.ok(!pressed.includes('b4') && !pressed.includes('a3'), pressed.join());
  // Two branches wake at once, the first one never comes back; the second waits in the queue.
  const late = 'const both = ask("go"); const spin = async () => { await both; for (;;) {} }; const press = async () => { await both; await ask("late"); }; await Promise.all([spin(), press()])';
  assert.equal((await go(late, { owner: 'beside', call, timeoutMs: 300 })).error.kind, 'time');
  await go('await rest(100)', { owner: 'beside', call });
  assert.ok(!pressed.includes('late'));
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

test('programs: what looks odd and is right still runs', () => {
  const became = (code) => prepare(code).source;
  assert.doesNotMatch(became('"use strict";\nconst rows = [1];'), /use strict/);
  assert.match(became('"use strict";\nconst rows = [1];'), /\n +?.*void \(rows = \[1\]\)|\nvoid \(rows = \[1\]\)/);
  assert.doesNotThrow(() => prepare('grid.forEach((row) => { row.fill(0); })'));
  assert.match(became('found && tab.click("Save")'), /found && await tab\.click/);
  assert.match(became('found ? tab.click("Yes") : tab.click("No")'), /await tab\.click\("Yes"\) : await tab\.click\("No"\)/);
});

test('attempts: the same thing is not sent a second time by a loop', () => {
  // Steps as [op, args, outcome]; returns how many went out before one was held back.
  const sent = (...list) => { const begin = createAttempts(); let count = 0; try { for (const [op, args, outcome = 'sent'] of list) { begin(op, args, 1)(outcome); count += 1; } return 'all'; } catch (error) { assert.equal(error.code, 'REPEATED'); return count; } };
  const fill = (value, name = 'Name') => ['fill', { fields: [{ name, value }] }]; const press = (name, outcome, more = {}) => ['click', { target: { name }, ...more }, outcome];
  assert.equal(sent(fill('Eva'), press('Save'), fill('Eva'), press('Save')), 3);
  assert.equal(sent(fill('Eva'), press('Order', 'doubtful'), press('Order')), 2, 'the answer was lost, or the result did not come');
  assert.equal(sent(press('Order', 'doubtful'), press('Order')), 1, 'also without a form');
  assert.equal(sent(fill('Eva'), ['type', { text: 'a@b.c', target: { name: 'E-mail' } }], press('Save'), fill('Eva'), ['type', { text: 'a@b.c', target: { name: 'E-mail' } }], press('Save')), 5);
  assert.equal(sent(fill('Eva'), press('Save', 'doubtful'), press('Save', 'sent', { again: true })), 'all');
  assert.equal(sent(fill('Eva'), press('Save', 'refused'), press('Save')), 'all', 'the first one never went out');
  assert.equal(sent(press('Next'), press('Next'), press('Next')), 'all');
  assert.equal(sent(fill('Eva'), press('Save'), fill('Ira'), press('Save')), 'all');
  assert.equal(sent(press('Edit A'), fill('Done'), press('Save'), press('Edit B'), fill('Done'), press('Save')), 'all');
  assert.equal(sent(fill('Done'), press('Save'), ['navigate', { url: 'x' }], fill('Done'), press('Save')), 'all');
  assert.equal(sent(fill('Eva'), press('Save'), fill('Eva'), ['scroll', { by: 100 }], press('Save')), 4, 'scrolling changes nothing');
});

// --- the choice of an element ---

let node = 0;
const row = (cells, ...buttons) => buttons.map((name) => ({ role: 'button', axRole: 'button', name, backendNodeId: (node += 1), row: cells.join(' '), inRow: { parts: cells, labels: buttons.filter((one) => one !== name) } }));
const memory = (known, more = {}) => { const seen = nothingSeen(); learn(seen, known); return { seen, known, looked: null, touched: new Set(), acted: true, address: 'https://shop.example/list', ...more }; };
const fresh = { seen: nothingSeen(), known: null, looked: null, touched: new Set(), acted: true, address: 'https://shop.example/list' };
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
  assert.equal(choose(page, { name: 'Close', row: 'T-3' }, memory(list, { elsewhere: true })).entry, page[0]);
  // Opening an entry beside the list changes the address; the button is the very same one.
  const now = [{ ...row(['T-3', 'Printer offline', 'reopened'], 'Close')[0], backendNodeId: list[0].backendNodeId }];
  assert.throws(() => choose(now, { name: 'Close', row: 'T-3' }, memory(list, { elsewhere: true })), { code: 'ROW_CHANGED' });
});

test('element: two links to the same page are one, to different pages they are not', () => {
  const link = (address) => ({ role: 'link', name: 'Tarn Classic', href: address.slice(0, 120), link: address, backendNodeId: (node += 1), row: '', inRow: null });
  const one = [link('https://shop.example/p/7'), link('https://shop.example/p/7')];
  assert.equal(choose(one, { name: 'Tarn Classic' }, fresh).entry, one[0]);
  const long = `https://shop.example/${'x'.repeat(130)}`;
  for (const [a, b] of [['https://shop.example/p/7', 'https://shop.example/p/8'], [`${long}1`, `${long}2`], ['https://shop.example/list#', 'https://shop.example/list#'], ['javascript:del()', 'javascript:del()']]) assert.throws(() => choose([link(a), link(b)], { name: 'Tarn Classic' }, fresh), { code: 'SEVERAL' });
});

test('element: the words of a row are not put together from different cells', () => {
  const book = (cells) => { try { return choose(row(cells, 'Book'), { name: 'Book', row: cells.want }, fresh).row; } catch (error) { return error.code; } };
  const is = (cells, want, expected) => assert.deepEqual(book(Object.assign([...cells], { want })), expected, want);
  is(['Room 5', '2 beds'], 'Room 2', 'NOT_FOUND');
  is(['Thomas Berg', 'Anna Lind'], 'Anna Berg', 'NOT_FOUND');
  is(['anna.berg@example.com', 'Kazan'], 'berg@example.com', 'NOT_FOUND');
  is(['B-30', 'Nord', 'overdue'], 'B-30 overdue', ['b-30', 'overdue']);
  // A row as the bridge shows it, cut or not, names that row.
  is(['B-30', 'Nord', 'overdue'], 'B-30 Nord overdue', ['b-30', 'nord', 'overdue']);
  is(['Ticket 411', 'Anna Berg', 'The printer in the room is loud'], 'Ticket 411 Anna Berg The printer in the roo…', ['ticket 411', 'anna berg']);
  const split = [{ ...row(['Order #', '1002'], 'Pay')[0] }]; split[0].inRow.lines = ['Order #1002'];
  assert.equal(choose(split, { name: 'Pay', row: 'Order #1002' }, memory(split)).entry, split[0]);
  // The filter "Overdue" above the list says nothing about the words in a row.
  const list = [{ role: 'button', name: 'Overdue', backendNodeId: 1, row: '', inRow: null }, ...row(['B-30', 'Overdue since 3 May'], 'Remind')];
  assert.equal(choose(list, { name: 'Remind', row: ['B-30', 'overdue'] }, memory(list)).entry, list[1]);
  assert.equal(choose(list, { name: 'Remind', row: ['B-30', { source: 'overdue|late', flags: 'i' }] }, memory(list)).entry, list[1]);
});

test('element: a whole name of one kind says nothing about another kind', () => {
  const entry = (role, name) => ({ role, name, backendNodeId: (node += 1), row: '', inRow: null });
  const page = [entry('text', 'Pick up in a shop'), entry('radio', 'Pick up in a shop Ready today, €1.50')];
  assert.equal(choose(page, { role: 'radio', name: 'Pick up in a shop' }, memory(page)).entry, page[1]);
  assert.equal(choose(page.slice(1), { name: 'Pick up in a shop' }, memory(page)).entry, page[1]);
  const [one, all] = [entry('button', 'Approve'), entry('button', 'Approve all')];
  for (const target of [{ role: 'button', name: 'Approve' }, { name: 'Approve' }]) assert.throws(() => choose([all], target, memory([one, all])), { code: 'NOT_FOUND' });
});

test('element: every way in which a row becomes another one', () => {
  const is = (then, now, target, expected, more) => assert.equal((() => { try { choose(now, { name: 'Pay', ...target }, memory(then, more)); return 'pressed'; } catch (error) { return error.code; } })(), expected, JSON.stringify(target));
  const [open, paid, plainRow] = [row(['B-30', 'Berg', 'open'], 'Pay'), row(['B-30', 'Berg', 'paid'], 'Pay'), row(['B-30', 'Berg'], 'Pay')];
  is(open, plainRow, { row: 'B-30' }, 'ROW_CHANGED'); // the badge went
  is(plainRow, paid, { row: 'B-30' }, 'ROW_CHANGED'); // a badge came
  is(open, paid, { row: 'B-30 paid' }, 'pressed'); // the program knows
  const others = row(['B-31', 'Berg', 'open'], 'Pay');
  for (const words of [['Berg', 'B-30'], ['B-30', 'Berg'], 'Berg B-30']) is([...open, ...others], [...paid, ...others], { row: words }, 'ROW_CHANGED');
  const sign = (alt) => { const [entry] = row(['B-30', 'Berg'], 'Pay'); entry.inRow.labels = [alt, 'Play']; return [entry]; };
  is(sign('Open'), sign('Paid'), { row: 'B-30' }, 'ROW_CHANGED');
  is(row(['L-1', 'Ready to ship'], 'Pay'), row(['L-1', 'Not ready to ship'], 'Pay'), { row: ['L-1', 'ready to ship'] }, 'NOT_FOUND');
  is(row(['L-1', 'Ready to ship, box 2'], 'Pay'), row(['L-1', 'Not ready to ship, box 2'], 'Pay'), { row: ['L-1', 'ready to ship'] }, 'ROW_CHANGED');
  const long = (tail) => { const [entry] = row(['B-30', 'Berg'], 'Pay'); Object.assign(entry.inRow, { cut: true, tail }); return [entry]; };
  is(long(1), long(1), { row: 'B-30' }, 'pressed');
  is(long(1), long(2), { row: 'B-30' }, 'ROW_CHANGED');
  // What the program did in this row itself is no news.
  is(open, paid, { row: 'B-30' }, 'pressed', { touched: new Set([`${paid[0].inRow.node}|${paid[0].inRow.head}`]) });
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
  assert.equal(chooseFields(form, [{ name: 'E-mail' }], fresh)[0].name, 'E-mail *');
  assert.throws(() => chooseFields(form, [{ name: 'E-mail' }, { name: 'Name' }], fresh), /there is no field "Name"; nothing was filled in\. Fields: "Company name", "E-mail \*"/);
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

test('no references, and what the extension knows about values', () => {
  const says = (error, step) => explain(error, { op: 'click', target: { role: 'link', name: 'Rooms' }, ...step }).message;
  assert.match(says({ code: 'TARGET_COVERED', message: 's33e1 (link "Rooms") is covered by dialog "Planning"' }), /^link "Rooms" is covered by dialog "Planning"/);
  assert.match(says({ code: 'VALUE_NOT_APPLIED', message: 'the page did not keep "7"; s3e1 shows ""', next: 'A code field may have sent it on already.' }), /keep "7"; link "Rooms" shows ""\. A code field may have sent it on already\.$/);
  assert.match(says({ code: 'VALUE_NOT_APPLIED', message: 'x' }), /tab\.type/);
});

test('a call offered for copying has the form of its function', () => {
  const near = [{ role: 'textbox', name: 'Message', row: 'Eva', fits: true, named: true }];
  const offered = (op, method = op) => explain({ code: 'NOT_FOUND', message: 'x', data: { near } }, { op, method, target: { name: 'Message' } }).message;
  assert.match(offered('type'), /tab\.type\("text", \{into: \{role: "textbox", name: "Message", row: "Eva"\}\}\)/);
  assert.match(offered('scroll'), /tab\.scroll\(\{in: \{role/);
  assert.match(offered('shot', 'picture'), /tab\.picture\(\{of: \{role/);
});

test('the rules about words are the same in the extension and in the sandbox', () => {
  assert.equal(fs.readFileSync(path.join(root, 'plugin/program/words.mjs'), 'utf8'), fs.readFileSync(path.join(root, 'extension/src/words.js'), 'utf8'));
});

test('a hint never offers a press that the agent did not mean', () => {
  const near = (fits) => explain({ code: 'NOT_FOUND', message: 'x', data: { near: [{ role: 'button', name: 'Ship order', row: 'Order 4119', fits }] } }, { op: 'click', target: { role: 'button', name: 'Mark as shipped', row: '4119' } }).message;
  assert.match(near(true), /tab\.click\(\{role: "button", name: "Ship order", row: "4119"\}\)/);
  assert.doesNotMatch(near(false), /tab\.click/);
});

test('a long page is printed in parts, and a program has it whole', async () => {
  const items = Array.from({ length: 900 }, (_, i) => (i % 100 === 99 ? { role: 'heading', name: `Part ${(i + 1) / 100}`, depth: 0 } : { role: 'text', name: `Row number ${i + 1} of the list`, depth: 0 }));
  const broker = { request: async () => ({ items, url: 'https://example.com/' }) };
  const programs = await createProgramRunner({ broker, policy: {}, ownerOf: () => ({ id: 'p', name: 'p' }), deadlineFor: () => 1000 });
  try {
    const run = async (code) => (await programs.run({ code }, {})).text;
    const first = await run('const tab = browser.tab(7); inspect(await tab.look())');
    assert.ok(first.length < 13500, String(first.length));
    const [, next] = /… lines (\d+) to 900 are not printed\. Headings there: \d+ "Part \d", .*900 "Part 9"\. To go on: tab\.look\(\{from: \1\}\)/.exec(first);
    const second = await run(`inspect(await tab.look({from: ${next}}))`);
    assert.ok(second.includes(`"Row number ${next} of the list"`) && !second.includes(`"Row number ${next - 1} of the list"`));
    assert.match(await run('inspect((await tab.look()).includes("Row number 899"), (await tab.look()).split("\\n").length)'), /\ntrue 900\n/);
    assert.match(await run('inspect(await tab.look({name: "Part 9"}))'), /\nheading "Part 9"\n/);
    const rows = await run('inspect(await tab.look({role: "text", name: /Row number/}))');
    const [, more] = /To go on: (tab\.look\(\{role: "text", name: \/Row number\/, from: \d+\}\))/.exec(rows);
    const lastShown = Number(/Row number (\d+) of the list"\n…/.exec(rows)[1]);
    const next2 = await run(`inspect(await ${more})`);
    assert.ok(Number(/Row number (\d+)/.exec(next2)[1]) - lastShown <= 2, 'the advice goes on where the print ended');
    assert.match(await run('inspect(await tab.look({from: 901}))'), /there are only 900 lines/);
  } finally { programs.close(); }
});

test('the functions named in the help are there, and its example runs', async () => {
  const help = fs.readFileSync(path.join(root, 'plugin/program/help.txt'), 'utf8');
  const asked = []; let shots = 0; let opened = 0;
  const broker = { request: async ({ op, args }) => { asked.push([op, args.target?.row]); return op === 'close' ? { closed: true } : op === 'open' ? { tabId: (opened += 1), url: 'https://example.com/', title: 'x' } : op === 'look' ? { items: [], url: 'https://example.com/' } : args.target?.name === 'Nope' ? Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND', data: { near: [] } })) : { after: {}, expectation: 'met' }; } };
  const programs = await createProgramRunner({ broker, policy: {}, ownerOf: () => ({ id: 'h', name: 'h' }), deadlineFor: () => 1000, filesOf: async (files) => files, savePicture: async () => ({ n: (shots += 1) }), statusText: async () => 'fine' });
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
    assert.match(await run('inspect(browser.tab().id === tab.id, browser.tab(tab.id).url)'), /\ntrue https:\/\/example\.com\/\n/);
    // Pages that were only read are closed again and are not "the tab".
    assert.match(await run('await browser.read(["https://example.com/a"]); inspect(browser.tab().id === tab.id)'), /\ntrue\n/);
    assert.match(await run('inspect(tab.url())'), /url is a value, not a function: write \.url without brackets/);
    // A refusal that no line received is told, with or without a program that goes on.
    assert.match(await run('const nope = () => { tab.click({ name: "Nope" }); }; nope(); await pause(50); inspect("done")'), /done[\s\S]*Nobody waited for this step, and it was refused:\nNOT_FOUND: x/);
    assert.doesNotMatch(await run('try { await tab.click({ name: "Nope" }); } catch {} inspect("done")'), /Nobody waited/);
    // A picture stays the picture it was.
    await run('const before = await tab.picture()');
    const compared = await programs.run({ code: 'const after = await tab.picture(); inspect(before, after)' }, {});
    assert.deepEqual(compared.images.map(({ n }) => n), [1, 2]);
    await run('for (let i = 0; i < 10; i++) await tab.picture()');
    assert.match(await run('inspect(before)'), /no longer kept/);
    assert.match(await run('fetch("x")'), /There is no fetch here/);
    assert.match(await run('tab.id + 1'), /inspect\(tab\.id \+ 1\)/);
  } finally { programs.close(); }
});
