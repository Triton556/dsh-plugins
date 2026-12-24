// Which element do the words of an agent mean, and is it still what it decided about?
//
// A program says {role, name, row}: "Send reminder" in the row "B-30", "overdue". The page
// is read again for every step, so rows may move. Three things keep a step from hitting
// the wrong one:
// 1. Only whole words count, and words that once were a whole cell or label go on meaning
//    exactly that: "Anna Berg" never becomes "Anna Berg-Lind", nor "Approve" "Approve all".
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

const FIELD = /^(textbox|searchbox|combobox|listbox|checkbox|switch|radio|spinbutton|slider|date|time|month|week|datetime|color)$/i;
const CONTROL = /^(button|link|checkbox|radio|switch|combobox|listbox|textbox|searchbox|spinbutton|slider|tab|option|menuitem\w*|treeitem|clickable|date|time|datetime|color)$/i;

// "Berg-Lind", "R-20" and "o'clock" are one word each.
export const plain = (text) => (String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+(?:[-_'’][\p{L}\p{N}]+)*/gu) || []).join(' ');
const has = (text, want) => { const words = plain(want); return words ? ` ${plain(text)} `.includes(` ${words} `) : String(text ?? '').includes(String(want)); };
const same = (text, want) => (plain(want) ? plain(text) === plain(want) : String(text ?? '').trim() === String(want).trim());

const cellsOf = ({ inRow }) => (inRow ? [...inRow.parts, ...(inRow.labels || []), ...(inRow.title ? inRow.title.parts : [])] : []);

// The pattern of a regular expression as the program sends it: { source, flags }.
const pattern = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? new RegExp(value.source, String(value.flags || '').replace(/[gy]/g, '')) : null);

const stands = (word, cells, whole) => (whole.has(plain(word)) ? cells.some((cell) => same(cell, word)) : cells.some((cell) => has(cell, word)) || has(cells.join(' '), word));

// The words of a row in the form in which the row fits them, or null.
export function fits(row, entry, whole) {
  const cells = cellsOf(entry);
  if (!cells.length) return null;
  const expression = pattern(row);
  if (expression) return expression.test(cells.join(' ')) ? row : null;
  if (Array.isArray(row)) return row.every((word) => stands(word, cells, whole)) ? row.map(String) : null;
  if (stands(row, cells, whole)) return String(row);
  // "B-30 overdue" with the customer and the sum between the two.
  const words = String(row).split(/\s+/).filter((word) => plain(word));
  return !whole.has(plain(row)) && words.length > 1 && words.every((word) => stands(word, cells, whole)) ? words : null;
}

function nameFits(name, entry, whole) {
  if (name === undefined) return true;
  const expression = pattern(name);
  if (expression) return expression.test(entry.name || '');
  return !plain(name) || whole.has(plain(name)) ? same(entry.name, name) : has(entry.name, name);
}

export function pick(entries, target, whole = new Set()) {
  const role = target.role === undefined ? undefined : String(target.role).toLowerCase();
  let list = entries.filter((entry) => entry.backendNodeId && (role === undefined || entry.role.toLowerCase() === role) && nameFits(target.name, entry, whole) && (target.row === undefined || fits(target.row, entry, whole)));
  const narrow = (better) => { const some = list.filter(better); if (some.length) list = some; };
  if (typeof target.row === 'string' && list.length > 1) narrow((entry) => cellsOf(entry).some((cell) => same(cell, target.row)));
  if (typeof target.name === 'string' && list.length > 1) narrow((entry) => same(entry.name, target.name));
  return list;
}

// Has the row become another one since the agent looked? Returns the texts it had then.
export function changedSince(then, now, target) {
  if (!then || !then.inRow || !now.inRow || then.inRow.cut || now.inRow.cut) return null;
  // The heading above counts only when both have one: a button that is the last of its
  // kind is told by a larger block than one among many.
  const both = Boolean(then.inRow.title && now.inRow.title);
  const textsOf = ({ inRow }) => [...inRow.parts, ...(both ? inRow.title.parts : [])];
  const before = [...textsOf(then), ...cellsOf(then)].map(numberless);
  const named = [target.row].flat().filter((word) => typeof word === 'string');
  const id = named[0];
  const other = textsOf(now).filter((text) => !before.includes(numberless(text)) && !named.some((word) => word !== id && has(text, word)) && !(named.length === 1 && String(id).split(/\s+/).slice(1).some((word) => plain(word) && same(text, word))));
  return other.length ? { was: clip(then.row, 90), now: clip(now.row, 90), other } : null;
}

export const shownAs = (entry) => `${entry.role}${entry.name ? ` ${JSON.stringify(entry.name)}` : ''}${entry.row ? ` (in ${JSON.stringify(clip(entry.row, 90))})` : ''}`;
const told = (target) => [target.role, target.name === undefined ? '' : pattern(target.name) ? `/${target.name.source}/` : said(target.name), target.row === undefined ? '' : `in ${pattern(target.row) ? `/${target.row.source}/` : said(target.row)}`].filter(Boolean).join(' ') || 'element';
const brief = (entry) => ({ role: entry.role, name: entry.name || '', row: entry.row ? clip(entry.row, 90) : '' });

// memory: { whole: Set, known, looked, acted }. Returns { entry, row }.
export function choose(entries, target, memory) {
  const { whole } = memory;
  let list = pick(entries, target, whole);
  // The picture and the name of an article lead to the same page: either will do.
  if (list.length > 1 && list.every((entry) => entry.href && entry.href === list[0].href && !/^javascript:/i.test(entry.href))) list = list.slice(0, 1);
  if (list.length > 1) {
    throw new BridgeError('SEVERAL', `${list.length} elements fit ${told(target)}:\n${list.slice(0, 6).map((entry) => `  ${shownAs(entry)}`).join('\n')}${list.length > 6 ? `\n  and ${list.length - 6} more` : ''}`, { data: { several: list.slice(0, 6).map(brief) } });
  }
  if (!list.length) {
    const words = target.row === undefined || pattern(target.row) ? [] : [target.row].flat().flatMap((text) => String(text).split(/\s+/)).filter((word) => plain(word));
    const id = words.find((word) => /\d/.test(word)) || words[0];
    const controls = entries.filter((entry) => entry.backendNodeId && CONTROL.test(entry.role));
    const named = (entry) => target.name !== undefined && nameFits(target.name, entry, whole);
    // The same name first: often only the role was wrong.
    const near = (id ? controls.filter((entry) => fits(target.row, entry, whole) || stands(id, cellsOf(entry), whole)) : controls.filter(named)).sort((a, b) => named(b) - named(a));
    const role = String(target.role || '').toLowerCase();
    const alike = near.length || !role ? [] : [...new Set(entries.filter((entry) => entry.role.toLowerCase() === role && entry.name).map((entry) => JSON.stringify(clip(entry.name, 60))))];
    const there = near.length || !role ? '' : alike.length ? `. With the role ${role} there are: ${alike.slice(0, 12).join(', ')}${alike.length > 12 ? ` and ${alike.length - 12} more` : ''}` : `. Nothing there has the role ${role}`;
    throw new BridgeError('NOT_FOUND', `there is no ${told(target)} on the page${near.length ? `. ${id && near.some((entry) => fits(target.row, entry, whole)) ? 'That row has now' : 'The nearest there is'}: ${near.slice(0, 4).map(shownAs).join('; ')}` : there}`, { data: { near: near.slice(0, 4).map((entry) => ({ ...brief(entry), fits: Boolean(target.row === undefined || fits(target.row, entry, whole)), named: named(entry) })) } });
  }
  const [entry] = list;
  const seenIn = (known) => {
    if (!known) return null;
    const id = Array.isArray(target.row) ? target.row[0] : target.row;
    const found = pick(known, { ...(target.role === undefined ? {} : { role: target.role }), ...(id === undefined ? { name: entry.name } : { row: id }) }, whole).filter((one) => same(one.name, entry.name));
    return found.length === 1 ? found[0] : null;
  };
  // Without words for the row, what stands around the button may change by the program's
  // own doing. Before its first step nothing of that is its doing yet.
  if (!memory.elsewhere && (target.row !== undefined || !memory.acted)) {
    const change = changedSince(seenIn(memory.known) || seenIn(memory.looked), entry, target);
    if (change) throw new BridgeError('ROW_CHANGED', `before this program began, it stood in ${JSON.stringify(change.was)}; now that is ${JSON.stringify(change.now)}`, { data: { change } });
  }
  return { entry, row: target.row === undefined || pattern(target.row) ? undefined : fits(target.row, entry, whole) };
}

export function chooseFields(entries, fields) {
  const own = entries.filter((entry) => entry.backendNodeId && FIELD.test(entry.role));
  return fields.map((field) => {
    const list = pick(own, { ...(field.role ? { role: field.role } : {}), ...(field.row === undefined ? {} : { row: field.row }) }).filter((entry) => same(entry.name, field.name));
    if (list.length === 1) return list[0];
    const names = [...new Set(own.map((entry) => JSON.stringify(entry.name || '(no name)')))].slice(0, 30).join(', ');
    if (!list.length) throw new BridgeError('NOT_FOUND', `there is no field ${said(field.name)}${field.row === undefined ? '' : ` in ${said(field.row)}`}; nothing was filled in. Fields: ${names || 'none'}`, { data: { fields: own.slice(0, 30).map(brief) } });
    throw new BridgeError('SEVERAL', `${list.length} fields are called ${said(field.name)}; nothing was filled in:\n${list.slice(0, 6).map((entry) => `  ${shownAs(entry)}`).join('\n')}`, { data: { several: list.slice(0, 6).map(brief), field: true } });
  });
}

// --- with a tab ----------------------------------------------------------

// `elsewhere`: the tab shows another address than when the agent looked. What stood in a row
// there says nothing about the rows here.
const memories = new Map(); // `${owner}|${tabId}` -> { program, known, knownAt, looked, lookedAt, whole, acted, elsewhere }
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
    memories.set(keyOf(tab, owner), memory = { program, known: null, looked: null, whole: new Set(), acted: false });
  }
  if (memory.program !== program) Object.assign(memory, { program, known: memory.looked || memory.known, knownAt: memory.looked ? memory.lookedAt : memory.knownAt, acted: false });
  return memory;
}

const learn = (memory, entries) => { for (const entry of entries) { if (entry.name) memory.whole.add(plain(entry.name)); for (const cell of cellsOf(entry)) memory.whole.add(plain(cell)); } };

const addressOf = async (tab) => (await chrome.tabs.get(tab.tabId)).url;

// The program looks at the whole page. `shown`: the agent itself sees it, so its next
// decision is made by this.
export async function look(tab, owner, args) {
  const memory = memoryOf(tab, owner, args);
  const { entries, skipped } = await readAll(tab, owner);
  learn(memory, entries);
  const at = await addressOf(tab);
  if (!memory.known || args.shown) Object.assign(memory, { known: entries, knownAt: at });
  Object.assign(memory, { looked: entries, lookedAt: at });
  return { entries, skipped };
}

// Returns { ref, row } for the steps that work with references.
export async function findTarget(tab, owner, target, args) {
  const memory = memoryOf(tab, owner, args);
  const { entries } = await readAll(tab);
  memory.elsewhere = Boolean(memory.known) && await addressOf(tab) !== memory.knownAt;
  try {
    const { entry, row } = choose(entries, target, memory);
    return { ref: await keepOne(tab, owner, entry), row };
  } finally { learn(memory, entries); }
}

export async function findFields(tab, owner, fields, args) {
  const memory = memoryOf(tab, owner, args);
  const { entries } = await readAll(tab);
  learn(memory, entries);
  const refs = [];
  for (const entry of chooseFields(entries, fields)) refs.push(await keepOne(tab, owner, entry));
  return refs;
}

export function hasActed(tab, owner) { const memory = memories.get(keyOf(tab, owner)); if (memory) memory.acted = true; }
