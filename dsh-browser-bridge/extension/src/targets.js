// Which element do the words of an agent mean, and is it still what it decided about?
//
// A program says {role, name, row}: "Send reminder" in the row "B-30", "overdue". The page
// is read again for every step, so rows may move. Three things keep a step from hitting
// the wrong one:
// 1. Only whole words count (words.js), and words that once were a whole cell or a whole
//    name go on meaning exactly that: when "Anna Berg" is gone, "Anna Berg-Lind" does not
//    take the place, nor "Approve all" that of "Approve".
// 2. When several fit, or none, nothing is chosen.
// 3. A program is written by what the page said before it began. When the row says
//    something else by now ("overdue" became "paid"), the step is refused, unless the
//    program itself names what the row says now. Numbers may tick.
//
// The upper part knows nothing of Chrome and is tested without it.

import { BridgeError } from './errors.js';
import { keepOne, readAll } from './snapshot.js';
import { numberless } from './same.js';
import { clip, said } from './util.js';
import { wordRules } from './words.js';

const FIELD = /^(textbox|searchbox|combobox|listbox|checkbox|switch|radio|spinbutton|slider|date|time|month|week|datetime|color)$/i;
const CONTROL = /^(button|link|checkbox|radio|switch|combobox|listbox|textbox|searchbox|spinbutton|slider|tab|option|menuitem\w*|treeitem|clickable|date|time|datetime|color)$/i;

const { norm, strip, same, has, runs } = wordRules();

// What an agent has seen: the names of controls, each with its role, and the texts in rows.
// Kept apart, since a filter button "Overdue" says nothing about the words "Overdue since
// 3 May" in a row, nor the text "Pick up" about the radio button "Pick up, ready today".
export const nothingSeen = () => ({ names: new Set(), texts: new Set() });
const knows = (set, text) => set.has(norm(text));
const textsIn = (block) => [...block.parts, ...(block.lines || [])];
export function learn({ names, texts }, entries) {
  const add = (set, text) => { set.add(norm(text)); set.add(strip(text)); };
  for (const entry of entries) {
    if (entry.name && CONTROL.test(entry.role)) for (const role of ['', entry.role.toLowerCase()]) for (const text of [norm(entry.name), strip(entry.name)]) names.add(`${role}|${text}`);
    if (entry.inRow) for (const text of [...textsIn(entry.inRow), ...(entry.inRow.title ? textsIn(entry.inRow.title) : [])]) add(texts, text);
  }
}

// What a word of a row may stand in: a text, a line that a person reads as one ("Order #",
// "1002"), the name of a picture or control, the heading above.
const cellsOf = ({ inRow }) => (inRow ? [...textsIn(inRow), ...(inRow.labels || []), ...(inRow.beside || []), ...(inRow.title ? textsIn(inRow.title) : [])] : []);

// The pattern of a regular expression as the program sends it: { source, flags }.
const pattern = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? new RegExp(value.source, String(value.flags || '').replace(/[gy]/g, '')) : null);

// The words of a row in the form in which the row fits them, or null.
export function fits(row, entry, seen) {
  const cells = cellsOf(entry);
  if (!cells.length) return null;
  const one = (want) => {
    const expression = pattern(want);
    if (expression) return expression.test(cells.join(' ')) ? [] : null;
    if (cells.some((cell) => (knows(seen.texts, want) ? same : has)(cell, want))) return [String(want)];
    return runs(want, cells);
  };
  if (!Array.isArray(row)) return one(row);
  const each = row.map(one);
  return each.every(Boolean) ? each.flat() : null;
}

function nameFits({ name, role = '' }, entry, seen) {
  if (name === undefined) return true;
  const expression = pattern(name);
  if (expression) return expression.test(entry.name || '');
  return (seen.names.has(`${String(role).toLowerCase()}|${norm(name)}`) ? same : has)(entry.name, name);
}

export function pick(entries, target, seen = nothingSeen()) {
  const role = target.role === undefined ? undefined : String(target.role).toLowerCase();
  let list = entries.filter((entry) => entry.backendNodeId && (role === undefined || entry.role.toLowerCase() === role) && nameFits(target, entry, seen) && (target.row === undefined || fits(target.row, entry, seen)));
  // The better fit wins: "C" before "C++", "Anna Berg" before "Anna Berg, Kazan".
  const narrow = (better) => { const some = list.length > 1 ? list.filter(better) : []; if (some.length) list = some; };
  if (typeof target.name === 'string') { narrow((entry) => norm(entry.name) === norm(target.name)); narrow((entry) => same(entry.name, target.name)); }
  if (typeof target.row === 'string') narrow((entry) => cellsOf(entry).some((cell) => same(cell, target.row)));
  return list;
}

const controlNames = (entries, { inRow }) => new Set(entries.filter((entry) => entry.inRow && entry.inRow.node === inRow.node && CONTROL.test(entry.role)).map((entry) => norm(entry.name)));

// Has the row become another one since the agent looked? `then`, `now`: { entry, entries };
// `named`: the texts of the row that the program names.
// Returns the texts it had and has. A text that came counts as well as one that went: a badge
// "overdue" that is gone means as much as a new one "paid". Names of pictures and signs count
// too, those of buttons do not, since "Play" becomes "Pause" by the program's own doing.
export function changedSince(then, now, named = []) {
  if (!then || !then.entry.inRow || !now.entry.inRow) return null;
  // The heading above counts only when both have one: a button that is the last of its
  // kind is told by a larger block than one among many.
  const both = Boolean(then.entry.inRow.title && now.entry.inRow.title);
  const buttons = new Set([...controlNames(then.entries, then.entry), ...controlNames(now.entries, now.entry)]);
  const textsOf = ({ inRow }) => [...inRow.parts, ...(inRow.labels || []).filter((label) => !buttons.has(norm(label))), ...(both ? inRow.title.parts : [])];
  const [before, after] = [textsOf(then.entry), textsOf(now.entry)];
  const missingIn = (list) => { const known = new Set(list.map(numberless)); return (text) => !known.has(numberless(text)); };
  // A word that the program names and that no text had before: it knows the new state.
  const expected = (text) => named.some((word) => has(text, word) && !before.some((old) => has(old, word)));
  const came = after.filter(missingIn(before));
  const other = came.filter((text) => !expected(text));
  const went = came.length > other.length ? [] : before.filter(missingIn(after));
  // Of a long card only the beginning is written out; the rest is compared as one number.
  const tail = then.entry.inRow.cut && now.entry.inRow.cut && then.entry.inRow.tail !== now.entry.inRow.tail;
  return other.length || went.length || tail ? { was: clip(then.entry.row, 90), now: clip(now.entry.row, 90), other, went } : null;
}

export const shownAs = (entry) => `${entry.role}${entry.name ? ` ${JSON.stringify(entry.name)}` : ''}${entry.row ? ` (in ${JSON.stringify(clip(entry.row, 90))})` : ''}`;
const inWords = (value) => (pattern(value) ? `/${value.source}/` : Array.isArray(value) ? value.map(inWords).join(' and ') : said(value));
const told = (target) => [target.role, target.name === undefined ? '' : inWords(target.name), target.row === undefined ? '' : `in ${inWords(target.row)}`].filter(Boolean).join(' ') || 'element';
const brief = (entry) => ({ role: entry.role, name: entry.name || '', row: entry.row ? clip(entry.row, 90) : '' });

// Links to one page are one link: the picture and the name of an article. The address has to
// be another page, for "#" and the like do what a script makes of them, each something else.
const withoutHash = (url) => String(url || '').split('#')[0];
const toOnePage = (list, address) => list.every((entry) => entry.link && entry.link === list[0].link && !/^javascript:/i.test(entry.link) && withoutHash(entry.link) !== withoutHash(address));

const rowKey = ({ inRow }) => (inRow ? `${inRow.node}|${inRow.head}` : '');

// Refuses when the row is another one than the agent saw. `memory`: see below.
function assertSameRow(entries, entry, target, memory) {
  // What this program did in a row changes the row; that is no news to it.
  if (memory.touched.has(rowKey(entry))) return;
  const old = memory.known || memory.looked;
  if (!old) return;
  const words = [target.row].flat().filter((word) => word !== undefined);
  // All words first, then each by itself: the state among them may be the one that changed.
  const ways = words.length ? [words, ...words.map((word) => [word])] : [undefined];
  const found = ways.map((row) => pick(old, { ...(target.role === undefined ? {} : { role: target.role }), ...(row ? { row } : { name: entry.name }) }, memory.seen).filter((one) => same(one.name, entry.name))).find((list) => list.length === 1);
  if (!found) return;
  // At another address stands another list, unless it is the very same element: opening an
  // entry beside a list changes the address and not the list.
  if (memory.elsewhere && found[0].backendNodeId !== entry.backendNodeId) return;
  const change = changedSince({ entry: found[0], entries: old }, { entry, entries }, target.row === undefined ? [] : fits(target.row, entry, memory.seen));
  if (change) throw new BridgeError('ROW_CHANGED', `before this program began, it stood in ${JSON.stringify(change.was)}; now that is ${JSON.stringify(change.now)}`, { data: { change } });
}

// memory: { seen, known, looked, touched, acted, elsewhere, address }. Returns { entry, row }.
export function choose(entries, target, memory) {
  const { seen } = memory;
  let list = pick(entries, target, seen);
  if (list.length > 1 && toOnePage(list, memory.address)) list = list.slice(0, 1);
  if (list.length > 1) {
    throw new BridgeError('SEVERAL', `${list.length} elements fit ${told(target)}:\n${list.slice(0, 6).map((entry) => `  ${shownAs(entry)}`).join('\n')}${list.length > 6 ? `\n  and ${list.length - 6} more` : ''}`, { data: { several: list.slice(0, 6).map(brief) } });
  }
  if (!list.length) {
    const words = [target.row].flat().filter((text) => text !== undefined && !pattern(text)).flatMap((text) => String(text).split(/\s+/)).filter((word) => /[\p{L}\p{N}]/u.test(word));
    const id = words.find((word) => /\d/.test(word)) || words[0];
    const controls = entries.filter((entry) => entry.backendNodeId && CONTROL.test(entry.role));
    const named = (entry) => target.name !== undefined && nameFits(target, entry, seen);
    // The same name first: often only the role was wrong.
    const near = (id ? controls.filter((entry) => fits(target.row, entry, seen) || cellsOf(entry).some((cell) => has(cell, id))) : controls.filter(named)).sort((a, b) => named(b) - named(a));
    const role = String(target.role || '').toLowerCase();
    const alike = near.length || !role ? [] : [...new Set(entries.filter((entry) => entry.role.toLowerCase() === role && entry.name).map((entry) => JSON.stringify(clip(entry.name, 60))))];
    const there = near.length || !role ? '' : alike.length ? `. With the role ${role} there are: ${alike.slice(0, 12).join(', ')}${alike.length > 12 ? ` and ${alike.length - 12} more` : ''}` : `. Nothing there has the role ${role}`;
    throw new BridgeError('NOT_FOUND', `there is no ${told(target)} on the page${near.length ? `. ${id && near.some((entry) => fits(target.row, entry, seen)) ? 'That row has now' : 'The nearest there is'}: ${near.slice(0, 4).map(shownAs).join('; ')}` : there}`, { data: { near: near.slice(0, 4).map((entry) => ({ ...brief(entry), fits: Boolean(target.row === undefined || fits(target.row, entry, seen)), named: named(entry) })) } });
  }
  const [entry] = list;
  // Without words for the row, what stands around the button may change by the program's
  // own doing. Before its first step nothing of that is its doing yet.
  if (target.row !== undefined || !memory.acted) assertSameRow(entries, entry, target, memory);
  const row = target.row === undefined ? [] : fits(target.row, entry, seen);
  return { entry, row: row.length ? row : undefined };
}

export function chooseFields(entries, fields, memory) {
  const own = entries.filter((entry) => entry.backendNodeId && FIELD.test(entry.role));
  return fields.map((field) => {
    const list = pick(own, { ...(field.role ? { role: field.role } : {}), ...(field.row === undefined ? {} : { row: field.row }) }, memory.seen).filter((entry) => same(entry.name, field.name));
    const exact = list.filter((entry) => norm(entry.name) === norm(field.name));
    const [entry, ...more] = exact.length ? exact : list;
    const names = [...new Set(own.map((one) => JSON.stringify(one.name || '(no name)')))].slice(0, 30).join(', ');
    if (!entry) throw new BridgeError('NOT_FOUND', `there is no field ${said(field.name)}${field.row === undefined ? '' : ` in ${inWords(field.row)}`}; nothing was filled in. Fields: ${names || 'none'}`, { data: { fields: own.slice(0, 30).map(brief) } });
    if (more.length) throw new BridgeError('SEVERAL', `${list.length} fields are called ${said(field.name)}; nothing was filled in:\n${list.slice(0, 6).map((one) => `  ${shownAs(one)}`).join('\n')}`, { data: { several: list.slice(0, 6).map(brief), field: true } });
    // A field that is told by its row stands for that row, like a button.
    if (field.row !== undefined) assertSameRow(entries, entry, { role: entry.role, row: field.row }, memory);
    return entry;
  });
}

// --- with a tab ----------------------------------------------------------

// Per agent and tab: `seen` words of this document; `known`: the page as the agent saw it
// before the program began; `looked`: as it was read last; `touched`: rows in which this
// program did something; `elsewhere`: the tab shows another address than `known`.
const memories = new Map();
const keyOf = (tab, owner) => `${owner.id}|${tab.tabId}`;

export function forgetTargets(tabId, ownerId) {
  for (const key of [...memories.keys()]) {
    const [owner, tab] = key.split('|');
    if ((tabId === undefined || tab === String(tabId)) && (ownerId === undefined || owner === ownerId)) memories.delete(key);
  }
}

// `saw`: the program believes that this tab was looked at before. When the extension was
// restarted meanwhile, nobody can say what the agent saw.
function memoryOf(tab, owner, { program, saw } = {}) {
  let memory = memories.get(keyOf(tab, owner));
  if (!memory) {
    if (saw) throw new BridgeError('READ_FIRST', 'the browser extension was restarted and no longer knows what you saw in this tab', { next: 'Look at the page again, then go on.' });
    memories.set(keyOf(tab, owner), memory = { program, known: null, looked: null, seen: nothingSeen(), touched: new Set(), acted: false });
  }
  if (memory.program !== program) Object.assign(memory, { program, known: memory.looked || memory.known, knownAt: memory.looked ? memory.lookedAt : memory.knownAt, touched: new Set(), acted: false });
  return memory;
}

// Reads the page and brings the memory to the document that is there now.
async function read(tab, owner, memory, own) {
  const { entries, skipped } = await readAll(tab, own ? owner : undefined);
  const { url } = await chrome.tabs.get(tab.tabId);
  const document = entries[0]?.frame.loaderId;
  // Words of another document say nothing about this one.
  if (document && memory.document !== document) Object.assign(memory, { document, seen: nothingSeen() });
  Object.assign(memory, { address: url, elsewhere: Boolean(memory.known) && url !== memory.knownAt });
  return { entries, skipped, url };
}

// The program looks at the whole page. `shown`: the agent itself sees it, so its next
// decision is made by this.
export async function look(tab, owner, args) {
  const memory = memoryOf(tab, owner, args);
  const { entries, skipped, url } = await read(tab, owner, memory, true);
  learn(memory.seen, entries);
  if (!memory.known || args.shown) Object.assign(memory, { known: entries, knownAt: url });
  Object.assign(memory, { looked: entries, lookedAt: url });
  return { entries, skipped };
}

// Returns { ref, row } for the steps that work with references. `looking`: nothing will be
// done to the element.
export async function findTarget(tab, owner, target, args, { looking = false } = {}) {
  const memory = memoryOf(tab, owner, args);
  const { entries } = await read(tab, owner, memory);
  try {
    const { entry, row } = choose(entries, target, looking ? { ...memory, known: null, looked: null } : memory);
    if (!looking) memory.touching = [entry];
    return { ref: await keepOne(tab, owner, entry), row };
  } finally { learn(memory.seen, entries); }
}

export async function findFields(tab, owner, fields, args) {
  const memory = memoryOf(tab, owner, args);
  const { entries } = await read(tab, owner, memory);
  try {
    memory.touching = chooseFields(entries, fields, memory);
    const refs = [];
    for (const entry of memory.touching) refs.push(await keepOne(tab, owner, entry));
    return refs;
  } finally { learn(memory.seen, entries); }
}

// A step was carried out. What it did to its own row is the program's doing from now on.
export function hasActed(tab, owner) {
  const memory = memories.get(keyOf(tab, owner));
  if (!memory) return;
  memory.acted = true;
  for (const entry of memory.touching || []) if (entry.inRow) memory.touched.add(rowKey(entry));
  memory.touching = null;
}
