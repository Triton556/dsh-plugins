// The page as a short outline with references the agent can act on.
//
// A reference such as s3e14 belongs to snapshot 3 of this tab for this agent. It
// stays valid while the document, the element, its role and its name are the same,
// and while it stands in the same row (same.js), so a whole form can be filled from
// one snapshot. After any change the agent gets a new reference with the present text.

import { boxNode } from './comments/index.js';
import { BridgeError } from './errors.js';
import { send } from './debugger.js';
import { callOnObject, listFrames, objectOf } from './frames.js';
import * as inPage from './in-page.js';
import { identical, numberless, onlyNumbers, rowProblem, spot } from './same.js';
import { clip, quietly, said } from './util.js';

// Remembered per agent and tab. Every answer adds one, most of them small, and an
// agent may work through a long form with the references of its first look.
const KEEP = 60;
const KEEP_ENTRIES = 20000;
const CHANGES_SHOWN = 30;
const NEW_PAGE_SHOWN = 40; // a page with no more than this is shown with its texts
const DEFAULT_LIMIT = 250;
const MAX_LIMIT = 1500;
const OPTIONS_SHOWN = 12;
const LAYOUT_MS = 15000;
const ROW_TAGS = new Set(['LI', 'TR', 'ARTICLE']);
const ROW_ROLES = new Set(['row', 'listitem', 'option', 'article']);
const CELL_TAGS = new Set(['TD', 'TH']);
const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader']);
const WALL_TAGS = new Set(['NAV', 'MAIN', 'DIALOG']);
const WALL_ROLES = new Set(['navigation', 'main', 'dialog', 'alertdialog', 'menubar', 'menu', 'tablist', 'tree']);
const REGION_TAGS = new Set(['HEADER', 'FOOTER', 'FORM']);
const REGION_ROLES = new Set(['banner', 'contentinfo', 'form', 'toolbar']);
const CONTROL_TAGS = new Map([['A', 'link'], ['BUTTON', 'button'], ['SUMMARY', 'button'], ['INPUT', 'field'], ['SELECT', 'field'], ['TEXTAREA', 'field']]);
const CONTROL_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem']);

const ACTIONABLE = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'Date', 'DateTime', 'InputTime', 'ColorWell', 'PopUpButton', 'DisclosureTriangle']);
const LANDMARK = new Set(['heading', 'dialog', 'alertdialog', 'alert', 'status', 'Iframe', 'IframePresentational']);
const SPOKEN = new Set(['alert', 'status']);
const WHOLE = new Set(['Date', 'DateTime', 'InputTime', 'ColorWell']); // Chrome splits these into parts nobody needs
const NOISE = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'ListMarker', 'GenericContainer', 'Ignored', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
const ROLE_NAMES = { Date: 'date', DateTime: 'datetime', InputTime: 'time', ColorWell: 'color', PopUpButton: 'combobox', DisclosureTriangle: 'summary', Iframe: 'frame', IframePresentational: 'frame', StaticText: 'text', RootWebArea: 'page', image: 'img' };
const STATES = ['disabled', 'checked', 'pressed', 'expanded', 'selected', 'required', 'readonly', 'focused', 'invalid', 'modal'];

const store = new Map(); // `${owner}|${tabId}` -> [{ n, entries }]
const views = new Map(); // the same key -> what the page said when the agent last heard of it
// Numbers go on after a restart of the worker: a reference the agent still has in
// mind must end as STALE_REF, never point to another element.
const BLOCK = 100;
let counter = 0;
let reserved = 0;
let reserving = null;

async function reserve() {
  const { snapshotBlock = 0 } = (await quietly(() => chrome.storage.local.get('snapshotBlock'))) || {};
  const start = Math.max(counter, snapshotBlock);
  await quietly(() => chrome.storage.local.set({ snapshotBlock: start + BLOCK }));
  counter = start;
  reserved = start + BLOCK;
  reserving = null;
}

// The only place that hands out numbers. The check and the step happen without a
// pause between them, so two readers never get the same one.
async function nextNumber() {
  while (counter >= reserved) await (reserving = reserving || reserve());
  counter += 1;
  return counter;
}

// The rest of a long text as one number.
function hashOf(start, text) {
  let hash = start;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return hash;
}

const roleOf = (node) => (node.role && node.role.value) || '';
const nameOf = (node) => clip(node.name && node.name.value, 200);

export function forgetSnapshots(tabId, ownerId) {
  for (const key of [...store.keys()]) {
    const [owner, tab] = key.split('|');
    if ((tabId === undefined || tab === String(tabId)) && (ownerId === undefined || owner === ownerId)) { store.delete(key); views.delete(key); }
  }
}

export async function takeSnapshot(tab, owner, { mode = 'interactive', limit, cursor, query, ref } = {}) {
  const key = `${owner.id}|${tab.tabId}`;
  const size = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  if (cursor) return nextPage(key, cursor, size);
  const root = ref ? await resolveRef(tab, owner, ref, { looking: true }) : null;
  const { entries, skipped } = await readTab(tab, mode, root);
  if (!root) views.set(key, known(mode === 'content' ? entries : (await readTab(tab, 'content', null)).entries));
  const snapshot = await keepSnapshot(key, query ? search(entries, query) : entries);
  return { ...page(snapshot, 0, size), ...(skipped.length ? { unreadFrames: skipped } : {}) };
}

// Everything on the page with its texts, for programs. With an owner it also counts as
// what this agent has heard of the page last.
export async function readAll(tab, owner) {
  const read = await readTab(tab, 'content', null);
  if (owner) views.set(`${owner.id}|${tab.tabId}`, known(read.entries));
  return read;
}

export async function keepOne(tab, owner, entry) {
  const { entries: [kept] } = await keepSnapshot(`${owner.id}|${tab.tabId}`, [{ ...entry, depth: 0 }]);
  return kept.ref;
}

// An entry as data. `twin`: others have the same role and name, so its row counts.
export const itemOf = (entry) => ({
  role: entry.role, name: entry.name || '',
  ...(entry.value !== undefined && entry.value !== null && entry.value !== '' ? { value: clip(entry.value, 200) } : {}),
  ...Object.fromEntries(Object.entries(entry.states || {}).filter(([state, value]) => value !== undefined && state !== 'level')),
  ...(entry.options ? { options: entry.options } : {}), ...(entry.href ? { href: entry.href } : {}), ...(entry.row ? { row: clip(entry.row, 200) } : {}),
  ...(entry.near ? { twin: true } : {}), depth: entry.depth,
});

async function readTab(tab, mode, root) {
  const { frames, skipped } = await listFrames(tab);
  const inside = root ? frames.filter((frame) => frame.frameId === root.frame.frameId) : frames.filter((frame) => !frame.parent);
  const entries = [];
  for (const frame of inside) await readFrame(tab, frame, { frames, mode, entries, depth: 0, from: root && root.backendNodeId, skipped });
  return { entries: mode === 'content' ? withoutRepeats(entries) : entries, skipped };
}

async function keepSnapshot(key, entries) {
  const snapshot = { n: await nextNumber(), entries };
  entries.forEach((entry, i) => { entry.ref = `s${snapshot.n}e${i + 1}`; });
  const kept = [...(store.get(key) || []), snapshot].slice(-KEEP);
  let size = kept.reduce((sum, item) => sum + item.entries.length, 0);
  while (kept.length > 3 && size > KEEP_ENTRIES) size -= kept.shift().entries.length;
  store.set(key, kept);
  return snapshot;
}

const identity = (entry) => `${entry.frame.frameId}:${entry.frame.loaderId}:${entry.backendNodeId}`;
// Focus moves with every action; that is not news.
const words = (entry) => line({ ...entry, ref: '', depth: 0, near: undefined, states: { ...entry.states, focused: undefined } });
const known = (entries) => new Map(entries.filter((entry) => entry.backendNodeId).map((entry) => [identity(entry), words(entry)]));

// What an action changed, compared with what the agent saw last. It spares the
// agent from reading the whole page again after every step.
export async function changesSince(tab, owner, { newPage = false, program } = {}) {
  const key = `${owner.id}|${tab.tabId}`;
  const seen = views.get(key);
  if (!seen && !newPage) return null;
  // Symbols that only the style sheet draws have no element to recognise.
  const entries = (await readTab(tab, 'content', null)).entries.filter((entry) => entry.backendNodeId);
  const now = known(entries);
  views.set(key, now);
  if (newPage || !entries.some((entry) => seen.has(identity(entry)))) {
    const small = entries.length <= NEW_PAGE_SHOWN;
    const snapshot = await keepSnapshot(key, small ? entries : (await readTab(tab, 'interactive', null)).entries);
    return { page: { ...page(snapshot, 0, NEW_PAGE_SHOWN), ...(small ? {} : { textsLeftOut: true }) } };
  }
  let changed = entries.filter((entry) => seen.get(identity(entry)) !== words(entry));
  let gone = [...seen].filter(([id]) => !now.has(id)).map(([, text]) => text.trim());
  // Many pages draw a whole list anew after every step. What stands there as before is no
  // news to a program; the single tools need the new references. The same message a second
  // time is news: "Could not save".
  if (program) {
    const drawn = new Map();
    for (const text of gone) drawn.set(text, (drawn.get(text) || 0) + 1);
    changed = changed.filter((entry) => {
      const text = words(entry).trim();
      if (seen.has(identity(entry)) || ['alert', 'status'].includes(entry.axRole) || !drawn.get(text)) return true;
      drawn.set(text, drawn.get(text) - 1);
      return false;
    });
    gone = [...drawn].flatMap(([text, times]) => Array(times).fill(text));
  }
  if (!changed.length && !gone.length) return { none: true };
  const snapshot = await keepSnapshot(key, changed.map((entry) => ({ ...entry, depth: 0 })));
  return {
    changed: snapshot.entries.slice(0, CHANGES_SHOWN).map((entry) => `${line(entry)}${seen.has(identity(entry)) ? '' : ' (new)'}`),
    ...(changed.length > CHANGES_SHOWN ? { more: changed.length - CHANGES_SHOWN } : {}),
    ...(gone.length ? { gone: gone.slice(0, 8).map((text) => clip(text, 80)), goneTotal: gone.length } : {}),
  };
}

// A caption right before its field says the same twice.
function withoutRepeats(entries) {
  return entries.filter((entry, i) => !(entry.axRole === 'StaticText' && entries[i + 1] && entries[i + 1].axRole !== 'StaticText' && entries[i + 1].name === entry.name));
}

function nextPage(key, cursor, size) {
  const [, n, from] = /^s(\d+):(\d+)$/.exec(String(cursor)) || [];
  const snapshot = (store.get(key) || []).find((item) => item.n === Number(n));
  if (!snapshot) throw new BridgeError('STALE_REF', `the snapshot behind cursor ${cursor} is no longer kept`, { next: 'Read the tab again with browser_ax without a cursor.' });
  return page(snapshot, Number(from), size);
}

function page(snapshot, from, size) {
  const part = snapshot.entries.slice(from, from + size);
  const end = from + part.length;
  return {
    snapshot: `s${snapshot.n}`, lines: part.map(line), from, returned: part.length, total: snapshot.entries.length,
    ...(end < snapshot.entries.length ? { nextCursor: `s${snapshot.n}:${end}` } : {}),
  };
}

function search(entries, query) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    const text = `${entry.role} ${entry.name} ${entry.value ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).map((entry) => ({ ...entry, depth: 0 }));
}

export function line(entry) {
  const parts = [entry.ref, entry.role];
  if (entry.name) parts.push(JSON.stringify(entry.name));
  if (entry.value !== undefined && entry.value !== null && entry.value !== '') parts.push(`value=${JSON.stringify(clip(entry.value, 120))}`);
  for (const [state, value] of Object.entries(entry.states || {})) if (value !== undefined) parts.push(value === true ? state : `${state}=${value}`);
  if (entry.options) parts.push(`options=[${entry.options.join(' | ')}]`);
  if (entry.href) parts.push(`→ ${entry.href}`);
  if (entry.near) parts.push(`(in ${JSON.stringify(entry.near)})`);
  return '  '.repeat(Math.min(entry.depth, 8)) + parts.join(' ');
}

async function readFrame(tab, frame, context) {
  const { mode, entries, depth, from, frames, skipped } = context;
  let nodes;
  try { ({ nodes } = await send(tab, 'Accessibility.getFullAXTree', { frameId: frame.frameId }, { sessionId: frame.sessionId, timeoutMs: 20000 })); }
  catch (error) {
    // A frame inside the page may be replaced while it is read.
    if (error.code !== 'CHROME_ERROR' || !frame.parent) throw error;
    skipped.push(frame.url.slice(0, 80));
    return;
  }
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const children = await childFrames(tab, frame, frames);
  const layout = await pageLayout(tab, frame);
  const start = entries.length;

  // The box in which the user writes a comment is no part of the page.
  const box = frame.parent ? undefined : await boxNode(tab);
  const visit = async (node, level, spoken) => {
    if (box && node.backendDOMNodeId === box) return;
    const role = roleOf(node);
    const kept = !node.ignored && keep(node, role, mode, spoken);
    if (kept) {
      const entry = describe(node, role, frame, level, mode);
      if (role === 'combobox' || role === 'PopUpButton') entry.options = optionNames(node, byId);
      if (SPOKEN.has(role) && !entry.name) entry.name = clip(textBelow(node, byId), 200);
      entries.push(entry);
      if (entry.options && entry.options.length) { delete entry.states.expanded; return; }
      delete entry.options;
    }
    if (WHOLE.has(role)) return;
    const child = children.get(node.backendDOMNodeId);
    if (child) await readFrame(tab, child, { ...context, depth: level + 1, from: null });
    const below = kept && role !== 'RootWebArea' ? level + 1 : level;
    for (const id of node.childIds || []) if (byId.has(id)) await visit(byId.get(id), below, kept && namesItsText(role) ? true : spoken);
  };

  const top = from ? nodes.find((node) => node.backendDOMNodeId === from) : nodes.find((node) => !node.parentId) || nodes[0];
  if (top) await visit(top, depth, false);
  if (!layout) {
    // A page that is too busy for this still gets its outline, but the rows are not
    // known, and resolveRef has to find out before anything is pressed.
    for (const entry of entries.slice(start)) if (entry.frame === frame) entry.rowUnknown = true;
    return;
  }
  if (mode !== 'full' && !from) mergeClickable(entries, start, layout, frame, mode);
  const own = entries.slice(start).filter((entry) => entry.frame === frame);
  for (const entry of own) {
    if (!ACTIONABLE.has(entry.axRole) && entry.axRole !== 'clickable') continue;
    const seen = layout.around(entry.backendNodeId);
    if (seen && seen.row) Object.assign(entry, { row: seen.row.text, inRow: seen.row.words, several: seen.several });
  }
  // Ten buttons "Delete" are told apart by the row they stand in.
  const names = new Map();
  for (const entry of own) if (entry.row) names.set(entry.role + entry.name, (names.get(entry.role + entry.name) || 0) + 1);
  for (const entry of own) if (entry.row && names.get(entry.role + entry.name) > 1) entry.near = clip(entry.row, 60);
}

// The name of these roles already contains the text inside them.
const namesItsText = (role) => ['button', 'link', 'heading', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio', 'switch', 'alert', 'status', 'treeitem', 'textbox', 'searchbox', 'spinbutton', 'combobox'].includes(role);

function keep(node, role, mode, spoken) {
  if (role === 'RootWebArea' || NOISE.has(role)) return mode !== 'full' ? false : role === 'generic' && Boolean(nameOf(node));
  if (mode === 'full') return true;
  if (ACTIONABLE.has(role) || LANDMARK.has(role)) return true;
  if (role === 'StaticText') return mode === 'content' && !spoken && Boolean(nameOf(node));
  if (mode === 'content' && ['image', 'img', 'row', 'table', 'list', 'listitem', 'figure', 'code', 'blockquote'].includes(role)) return role === 'row' || role === 'table' || (/^im/.test(role) && Boolean(nameOf(node)));
  return property(node, 'focusable') === true && Boolean(nameOf(node));
}

function property(node, name) {
  const found = (node.properties || []).find((item) => item.name === name);
  return found && found.value ? found.value.value : undefined;
}

function describe(node, role, frame, depth, mode) {
  const states = {};
  for (const state of STATES) {
    const value = property(node, state);
    if (value === undefined || value === null) continue;
    // "Not checked" and "closed" matter; "not disabled" is only noise.
    if (['checked', 'pressed', 'expanded', 'selected'].includes(state)) states[state] = value === true || value === 'true' ? true : value === 'mixed' ? 'mixed' : false;
    else if (value === true || value === 'true') states[state] = true;
  }
  if (states.selected === false && role !== 'tab') delete states.selected;
  const level = role === 'heading' ? property(node, 'level') : undefined;
  if (level) states.level = level;
  const url = mode !== 'interactive' && role === 'link' ? property(node, 'url') : undefined;
  return {
    role: ROLE_NAMES[role] || role, axRole: role, name: nameOf(node), value: node.value ? node.value.value : undefined,
    states, depth, frame, backendNodeId: node.backendDOMNodeId, ...(url ? { href: clip(url, 120), link: url } : {}), // `link` for comparing, `href` for showing
  };
}

function* descendants(node, byId) {
  for (const id of node.childIds || []) {
    const child = byId.get(id);
    if (!child) continue;
    yield child;
    yield* descendants(child, byId);
  }
}

function optionNames(node, byId) {
  const names = [];
  for (const child of descendants(node, byId)) if (roleOf(child) === 'option') names.push(nameOf(child));
  return names.length > OPTIONS_SHOWN ? [...names.slice(0, OPTIONS_SHOWN), `… ${names.length - OPTIONS_SHOWN} more`] : names;
}

function textBelow(node, byId) {
  const words = [];
  for (const child of descendants(node, byId)) if (roleOf(child) === 'StaticText') words.push(nameOf(child));
  return words.join(' ');
}

async function childFrames(tab, frame, frames) {
  const map = new Map();
  for (const child of frames) {
    if (child.parent !== frame.frameId) continue;
    try {
      const { backendNodeId } = await send(tab, 'DOM.getFrameOwner', { frameId: child.frameId }, { sessionId: frame.sessionId });
      map.set(backendNodeId, child);
    } catch (error) { if (error.code !== 'CHROME_ERROR') throw error; }
  }
  return map;
}

// Many pages build buttons from plain <div>s that assistive technology does not
// announce. Chrome knows which elements listen for clicks or show a hand cursor.
async function pageLayout(tab, frame) {
  let captured;
  try { captured = await send(tab, 'DOMSnapshot.captureSnapshot', { computedStyles: ['cursor', 'display'] }, { sessionId: frame.sessionId, timeoutMs: LAYOUT_MS }); }
  catch (error) { if (error.code === 'CHROME_ERROR' || error.code === 'PAGE_NOT_RESPONDING') return null; throw error; }
  const { strings, documents } = captured;
  const document = documents.find((item) => strings[item.frameId] === frame.frameId) || null;
  if (!document) return null;
  const { nodes, layout } = document;
  const cursor = new Map(layout.nodeIndex.map((index, i) => [index, strings[layout.styles[i][0]]]));
  const display = new Map(layout.nodeIndex.map((index, i) => [index, strings[layout.styles[i][1]]]));
  const listens = new Set((nodes.isClickable && nodes.isClickable.index) || []);
  const parentOf = nodes.parentIndex;
  const order = new Map(nodes.backendNodeId.map((id, i) => [id, i]));
  const box = frame.parent ? undefined : order.get(await boxNode(tab));
  if (box !== undefined) for (let i = box; i === box || parentOf[i] >= box; i += 1) cursor.delete(i);
  const candidates = [];
  for (const index of cursor.keys()) {
    const name = strings[nodes.nodeName[index]];
    if (nodes.nodeType[index] !== 1 || name === 'HTML' || name === 'BODY') continue;
    const hand = cursor.get(index) === 'pointer' && cursor.get(parentOf[index]) !== 'pointer';
    if (hand || listens.has(index)) candidates.push(index);
  }
  const textOf = (root, max = 80) => {
    const words = [];
    let length = 0;
    // Nodes are stored in document order, so the subtree of `root` follows it.
    for (let i = root + 1; i < parentOf.length && length < max + 40; i += 1) {
      if (parentOf[i] < root) break;
      if (nodes.nodeType[i] === 3 && cursor.has(i)) { const word = strings[nodes.nodeValue[i]] || ''; words.push(word.trim()); length += word.length; }
    }
    return clip(words.filter(Boolean).join(' '), max);
  };
  const attribute = (index, name) => {
    const pairs = nodes.attributes[index] || [];
    for (let i = 0; i < pairs.length; i += 2) if (strings[pairs[i]] === name) return strings[pairs[i + 1]] || '';
    return '';
  };
  // The block a text stands in: what a person reads as one line may be many nodes, such
  // as "Order #", "1002" and "Anna".
  const lineOf = (index) => { let i = parentOf[index]; while (parentOf[i] >= 0 && /^(inline|contents)$/.test(display.get(i) ?? 'contents')) i = parentOf[i]; return i; };
  const textAt = (index) => (nodes.nodeType[index] === 3 && cursor.has(index) ? strings[nodes.nodeValue[index]] || '' : '');
  // The same as lists: what same.js compares. One object per element, shared by
  // everything that stands in it.
  const words = new Map();
  const wordsOf = (root, max = 600) => {
    if (max === 600 && words.has(root)) return words.get(root);
    const found = { parts: [], lines: [], labels: [], cut: false, rest: 0, tail: 0, node: nodes.backendNodeId[root], head: '' };
    let length = 0;
    let line = { block: -1, texts: [] };
    const close = () => { const text = clip(line.texts.join(''), 300); if (line.texts.length && !found.head) found.head = text.toLowerCase(); if (line.texts.length > 1) found.lines.push(text); };
    for (let i = root + 1; i < parentOf.length && parentOf[i] >= root; i += 1) {
      if (!cursor.has(i)) continue;
      if (nodes.nodeType[i] === 1 && !found.cut) for (const name of ['alt', 'aria-label']) { const label = clip(attribute(i, name), 200); if (label) found.labels.push(label); }
      if (!textAt(i)) continue;
      const text = clip(textAt(i), 200);
      if (length > max) { found.cut = true; found.rest = hashOf(found.rest, textAt(i)); found.tail = hashOf(found.tail, numberless(textAt(i))); continue; }
      if (lineOf(i) !== line.block) { close(); line = { block: lineOf(i), texts: [] }; }
      line.texts.push(textAt(i));
      if (!text) continue;
      found.parts.push(text);
      length += text.length;
    }
    close();
    if (max === 600) words.set(root, found);
    return found;
  };
  const isLabel = (index) => strings[nodes.nodeName[index]] === 'LABEL';
  const tagOf = (index) => strings[nodes.nodeName[index]];
  const last = parentOf.map((_, i) => i); // the end of each subtree
  for (let i = parentOf.length - 1; i > 0; i -= 1) if (parentOf[i] >= 0) last[parentOf[i]] = Math.max(last[parentOf[i]], last[i]);
  const holds = (outer, inner) => inner >= outer && inner <= last[outer];
  const up = function* (index) { for (let i = parentOf[index]; i >= 0 && tagOf(i) !== 'BODY'; i = parentOf[i]) yield i; };

  // Controls, and for every node the control or label it stands in.
  const hands = new Set(candidates);
  const isField = (index) => CONTROL_TAGS.get(tagOf(index)) === 'field';
  const isLink = (index) => tagOf(index) === 'A' || attribute(index, 'role') === 'link';
  const isControl = (index) => nodes.nodeType[index] === 1 && cursor.has(index) && (CONTROL_TAGS.has(tagOf(index)) || CONTROL_ROLES.has(attribute(index, 'role')) || hands.has(index));
  const controls = [];
  const isOne = new Array(parentOf.length).fill(false);
  const within = new Array(parentOf.length).fill(-1);
  const labelFor = new Map();
  for (let i = 0; i < parentOf.length; i += 1) {
    const parent = parentOf[i];
    if (parent >= 0) within[i] = tagOf(parent) === 'LABEL' || isOne[parent] ? parent : within[parent];
    if (isControl(i)) { isOne[i] = true; controls.push(i); }
    if (tagOf(i) === 'LABEL' && attribute(i, 'for')) labelFor.set(attribute(i, 'for'), i);
  }
  const nameOfControl = (index) => {
    const label = isField(index) ? [...up(index)].find((i) => tagOf(i) === 'LABEL') ?? labelFor.get(attribute(index, 'id')) : undefined;
    return attribute(index, 'aria-label') || (label !== undefined && textOf(label)) || textOf(index)
      || wordsOf(index).labels[0] || attribute(index, 'placeholder') || attribute(index, 'title') || attribute(index, 'name');
  };
  const kindOf = (index) => [tagOf(index), attribute(index, 'role'), attribute(index, 'type'), numberless(nameOfControl(index))].join('|');
  let kinds = null; // kind -> the controls of this kind, in the order of the page
  const alike = (index) => {
    if (!kinds) {
      kinds = new Map();
      for (const i of controls) { const kind = kindOf(i); if (!kinds.has(kind)) kinds.set(kind, []); kinds.get(kind).push(i); }
    }
    return kinds.get(kindOf(index)) || [];
  };
  // The nearest ones of its kind before and after it, apart from those it holds or
  // stands in.
  const neighbours = (index) => {
    const group = alike(index);
    let at = group.length;
    for (let low = 0; low < at;) { const middle = (low + at) >> 1; if (group[middle] < index) low = middle + 1; else at = middle; }
    let [before, after] = [at - 1, at];
    while (before >= 0 && holds(group[before], index)) before -= 1;
    while (after < group.length && holds(index, group[after])) after += 1;
    return [group[before], group[after]].filter((i) => i !== undefined);
  };
  // Does a block say anything beyond its buttons and the labels of its fields? 'text',
  // 'links' when only its links do, such as a title that is one, or ''.
  const says = (block, index) => {
    let answer = '';
    for (let i = block + 1, length = 0; i <= last[block] && length < 600; i += 1) {
      if (!cursor.has(i)) continue;
      const said = nodes.nodeType[i] === 3 ? (strings[nodes.nodeValue[i]] || '').trim() : attribute(i, 'alt').trim();
      if (!/[\p{L}\p{N}]/u.test(said)) continue; // "·" and "|" say nothing
      length += said.length;
      const holder = within[i];
      if (holder < block || (holder !== index && tagOf(holder) !== 'LABEL' && holds(holder, index))) return 'text';
      if (holder !== index && !holds(index, holder) && isLink(holder)) answer = 'links';
    }
    return answer;
  };
  const remembered = (compute) => { const seen = new Map(); return (key) => { if (!seen.has(key)) seen.set(key, compute(key)); return seen.get(key); }; };
  const isHeading = (index) => /^H[1-6]$/.test(tagOf(index)) || attribute(index, 'role') === 'heading';
  const fieldsIn = remembered((block) => { let count = 0; for (let i = block + 1; i <= last[block]; i += 1) if (isOne[i] && isField(i)) count += 1; return count; });

  // Cards of one list: the same tag and classes, or built alike. The cells of a table row
  // belong together.
  const built = remembered((index) => { const tags = []; for (let i = index + 1; i <= last[index]; i = last[i] + 1) if (nodes.nodeType[i] === 1) tags.push(tagOf(i)); return tags.join(); });
  const classesOf = remembered((index) => attribute(index, 'class').split(/\s+/).filter(Boolean));
  const isCell = (index) => CELL_TAGS.has(tagOf(index)) || CELL_ROLES.has(attribute(index, 'role'));
  const sameCards = (one, two) => {
    if (tagOf(one) !== tagOf(two) || isCell(one)) return false;
    if (isRow(one)) return true;
    const [few, many] = [classesOf(one), classesOf(two)].sort((x, y) => x.length - y.length);
    return many.length ? few.length > 0 && few.every((name) => many.includes(name)) : built(one) === built(two);
  };
  // A link is a button too, where the card says something beside it.
  const hasButton = remembered((block) => { for (let i = block + 1; i <= last[block]; i += 1) if (isOne[i] && !isField(i) && (!isLink(i) || says(block, -1) === 'text')) return true; return false; });
  const hasControl = remembered((block) => { for (let i = block + 1; i <= last[block]; i += 1) if (isOne[i]) return true; return false; });
  const isRow = (index) => ROW_TAGS.has(tagOf(index)) || ROW_ROLES.has(attribute(index, 'role'));
  const isCard = remembered((index) => { for (let i = parentOf[index] + 1; i <= last[parentOf[index]]; i = last[i] + 1) if (i !== index && nodes.nodeType[i] === 1 && cursor.has(i) && sameCards(i, index)) return true; return false; });
  // Is this the first control of its kind in the card, and stand the others in a part of
  // their own?
  const opens = (card, index) => {
    const inside = alike(index).filter((i) => i !== index && holds(card, i) && !holds(index, i));
    return inside.every((i) => i > index && childOf(card, i) !== childOf(card, index) && !sameCards(childOf(card, i), childOf(card, index)));
  };
  const childOf = (outer, inner) => { let i = inner; while (parentOf[i] !== outer) i = parentOf[i]; return i; };
  // What stands around a control, to notice when its place got another content. For one
  // of several "Buy" that is the largest block without a second one; for a button that
  // exists once the nearest block with a text. A block that says nothing, or the same as
  // the one around the next control of the kind ("Reply Delete"), does not count.
  const placeOf = remembered((index) => {
    const beside = neighbours(index);
    let place = null;
    let sure = false;
    let level = 0;
    let placeLevel = 0;
    for (const i of up(index)) {
      level += 1;
      if (beside.some((other) => holds(i, other)) && isCard(i) && opens(i, index)) { place = i; break; }
      if (place !== null && beside.some((other) => holds(i, other))) {
        const twin = [...up(beside[0])][placeLevel - 1];
        if (sure || twin === undefined || identical(wordsOf(place), wordsOf(twin)) === false) break;
        place = null;
      }
      const kind = says(i, index);
      if (kind === 'text' || (kind && beside.length)) { place = i; placeLevel = level; sure = sure || kind === 'text'; if (!beside.length) break; }
      // What lies outside a menu bar, or outside a form that is filled, says nothing
      // about a button in it. The form or the footer of one card is no such border.
      if (WALL_TAGS.has(tagOf(i)) || WALL_ROLES.has(attribute(i, 'role')) || (!beside.length && tagOf(i) === 'FORM' && fieldsIn(i))) {
        // The card around the form of a single record, unless it is half the page.
        const card = parentOf[i];
        if (place === null && tagOf(i) === 'FORM' && card >= 0 && tagOf(card) !== 'BODY' && !wordsOf(card).cut) place = card;
        break;
      }
      if (place !== null && (REGION_TAGS.has(tagOf(i)) || REGION_ROLES.has(attribute(i, 'role')))) break;
    }
    return place;
  });
  // A text belongs to a control unless it stands in the card beside it. Returns that
  // card, or -1.
  const foreign = (piece, index) => {
    if (holds(index, piece) || holds(piece, index)) return -1;
    let common = parentOf[index];
    while (!holds(common, piece)) common = parentOf[common];
    const [theirs, ours] = [childOf(common, piece), childOf(common, index)];
    return sameCards(theirs, ours) && (isRow(theirs) || hasButton(theirs)) ? theirs : -1;
  };
  // The pieces of text in a block that can name a control, without those of the cards
  // beside it. `names`: also what only a screen reader says, and the control itself.
  const piecesIn = (place, index, limit, names = true) => {
    const pieces = [];
    // Without a block for each row only the order tells what belongs to a control: the
    // texts since the one before it.
    const beside = neighbours(index);
    const [before, after] = [beside.findLast((i) => i < index), beside.find((i) => i > index)];
    const start = before !== undefined && holds(place, before) ? last[before] + 1 : place;
    const end = after !== undefined && holds(place, after) && !isCard(place) ? last[index] : last[place];
    let line = { block: -1, texts: [] };
    const close = () => { if (names ? line.texts.length > 1 : line.texts.length) pieces.push(clip(line.texts.join(''), 300)); line = { block: -1, texts: [] }; };
    for (let i = start; i <= end && pieces.length < limit; i += 1) {
      if (!cursor.has(i)) continue;
      const said = nodes.nodeType[i] === 3 ? [textAt(i)] : [attribute(i, 'alt'), names ? attribute(i, 'aria-label') : ''];
      if (!said.some(Boolean)) continue;
      if (!names && holds(index, i)) { i = last[index]; continue; }
      const card = foreign(i, index);
      if (card >= 0) { i = last[card]; continue; }
      if (nodes.nodeType[i] === 3) {
        if (lineOf(i) !== line.block) { close(); line.block = lineOf(i); }
        line.texts.push(said[0]);
        if (!names) continue;
      }
      for (const text of said) if (text.trim()) pieces.push(clip(text, 300));
    }
    close();
    return pieces.filter((piece) => piece.trim());
  };
  const naming = (index) => {
    const beside = neighbours(index);
    const widest = [...up(index)].findLast((i) => !beside.some((other) => holds(i, other)));
    return piecesIn(Math.min(widest ?? index, placeOf(index) ?? index), index, 400);
  };
  // For a button that exists once also the heading above it counts, since the nearest text
  // may be only "or" or "This cannot be undone". Texts beside a field are left out: hints
  // come and go while a form is filled.
  const headingAbove = (index) => {
    const wall = [...up(index)].find((i) => WALL_TAGS.has(tagOf(i)) || WALL_ROLES.has(attribute(i, 'role'))) ?? 0;
    for (let i = index - 1; i > wall; i -= 1) {
      if (!isHeading(i) || !cursor.has(i) || holds(i, index) || within[i] > wall) continue;
      // It stands above the control, not in a card before it: only a bar with the title
      // may lie between.
      let common = parentOf[index];
      while (!holds(common, i)) common = parentOf[common];
      const bar = childOf(common, i);
      if (bar === i || (!wordsOf(bar).cut && wordsOf(bar).parts.join('').length < 200 && !hasControl(bar))) return i;
    }
    return null;
  };
  const wordsAround = remembered((index) => {
    const place = placeOf(index);
    const one = !neighbours(index).length;
    if (place === null && !one) return null;
    let around = place === null ? null : wordsOf(place);
    if (one && place !== null && fieldsIn(place)) {
      const besideField = (i) => { for (let k = parentOf[i]; k > place; k = parentOf[k]) if (fieldsIn(k)) return true; return false; };
      // `beside`: what is left out may still be named to say which place is meant.
      around = { ...around, parts: [], labels: [], beside: [...around.parts, ...around.labels], cut: false, rest: 0, partly: true };
      for (let i = place + 1; i <= last[place] && around.parts.length < 40; i += 1) if (textAt(i).trim() && within[i] < place && !besideField(i)) around.parts.push(clip(textAt(i), 200));
    }
    const heading = one ? headingAbove(index) : null;
    if (heading === null || (place !== null && holds(place, heading))) return around;
    return { ...(around || { parts: [], labels: [], cut: false, rest: 0, node: nodes.backendNodeId[heading] }), title: { ...wordsOf(heading) } };
  });
  const cardsOf = remembered((kind) => (kinds.get(kind) || []).map(wordsAround).filter(Boolean));
  const about = (index) => ({ text: textOf(index, 200) || wordsOf(index).labels.join(' '), words: wordsOf(index) });
  // An element and what stands around it. Null when it is not drawn.
  const around = (backendNodeId) => {
    const at = order.get(backendNodeId);
    if (at === undefined || !cursor.has(at)) return null;
    const words = wordsAround(at);
    return {
      own: about(at),
      row: words && { words, text: clip([...(words.title ? words.title.parts : []), ...(words.partly || placeOf(at) === null ? words.parts : piecesIn(placeOf(at), at, 40, false))].join(' '), 200) },
      several: neighbours(at).length > 0,
      pieces: () => naming(at),
      others: () => alike(at).filter((i) => i !== at).slice(0, 300).map(naming),
      // Every block of this kind, for a form that is filled.
      cards: () => cardsOf(kindOf(at)),
    };
  };
  // The label of a field that stands elsewhere: the field is listed under the same name.
  const fields = new Set(controls.filter(isField).map((i) => attribute(i, 'id')).filter(Boolean));
  const isFieldLabel = (index) => isLabel(index) && fields.has(attribute(index, 'for'));
  return { order, parentOf, candidates, backend: nodes.backendNodeId, textOf, wordsOf, isLabel, isFieldLabel, around };
}

function mergeClickable(entries, start, found, frame, mode) {
  const { order, parentOf, candidates, backend, textOf, wordsOf, isLabel, isFieldLabel } = found;
  const own = entries.slice(start).filter((entry) => entry.frame === frame && order.has(entry.backendNodeId));
  const actionable = new Set(own.filter((entry) => ACTIONABLE.has(entry.axRole)).map((entry) => order.get(entry.backendNodeId)));
  const inside = (index, set) => { for (let i = index; i >= 0; i = parentOf[i]) if (set.has(i)) return true; return false; };
  const holds = new Map();
  for (const index of actionable) for (let i = parentOf[index]; i >= 0; i = parentOf[i]) holds.set(i, (holds.get(i) || 0) + 1);

  // The veil behind a dialog listens for clicks too. As one clickable thing it would swallow
  // the text of the dialog.
  const dialogs = own.filter((entry) => /dialog$/.test(entry.axRole)).map((entry) => order.get(entry.backendNodeId));
  const aroundDialog = new Set();
  for (const index of dialogs) for (let i = index; i >= 0; i = parentOf[i]) aroundDialog.add(i);

  const added = [];
  const chosen = new Set();
  for (const index of candidates.sort((a, b) => a - b)) {
    // Inside a real button, or a wrapper that only collects the clicks of many.
    if (aroundDialog.has(index) || inside(index, actionable) || (holds.get(index) || 0) > 3 || inside(parentOf[index], chosen)) continue;
    if ((isLabel(index) && holds.has(index)) || isFieldLabel(index)) continue; // its field is listed already
    const name = textOf(index);
    if (!name) continue;
    chosen.add(index);
    added.push({ index, entry: { role: 'clickable', axRole: 'clickable', name, states: {}, frame, backendNodeId: backend[index], itself: wordsOf(index) } });
  }
  if (!added.length) return;

  const part = entries.splice(start);
  const out = [];
  let position = -1;
  let depth = 0;
  for (const entry of part) {
    const index = entry.frame === frame ? order.get(entry.backendNodeId) : undefined;
    if (index !== undefined) position = index;
    while (added.length && index !== undefined && added[0].index < position) {
      const { entry: extra } = added.shift();
      out.push({ ...extra, depth: entry.depth });
    }
    // The text of a clickable element is its name already.
    if (mode === 'content' && entry.axRole === 'StaticText' && index !== undefined && inside(index, chosen)) continue;
    depth = entry.depth;
    out.push(entry);
  }
  for (const { entry } of added) out.push({ ...entry, depth });
  entries.push(...out);
}

// --- references ----------------------------------------------------------

function find(owner, tabId, ref) {
  const [, n, e] = /^s(\d+)e(\d+)$/.exec(String(ref || '').trim()) || [];
  if (!n) throw new BridgeError('INVALID_REF', `${JSON.stringify(ref)} is not a reference`, { next: 'Use a reference such as s3e14 from browser_ax.' });
  const snapshot = (store.get(`${owner.id}|${tabId}`) || []).findLast((item) => item.n === Number(n));
  const entry = snapshot && snapshot.entries[Number(e) - 1];
  if (!entry) throw new BridgeError('STALE_REF', `${ref} does not belong to a snapshot you took of this tab`, { next: 'Read the tab with browser_ax and use a reference from that answer.' });
  return entry;
}

// Checks that the reference still means what the agent saw, and returns the
// element ready for use. A changed element comes back with a new reference.
// `row`: words the agent named; then the rest of the row may change. `filling`: what
// cardsBefore() saw before the first field of this call was set. `looking`: nothing will be sent, so what
// stands there now is as good as what stood there before.
export async function resolveRef(tab, owner, ref, { row, filling = null, looking = false } = {}) {
  const entry = find(owner, tab.tabId, ref);
  if (!entry.backendNodeId) throw new BridgeError('INVALID_REF', `${ref} has no element behind it`, { next: 'Use the element next to it.' });
  const { frames } = await listFrames(tab);
  const frame = frames.find((item) => item.frameId === entry.frame.frameId && item.loaderId === entry.frame.loaderId);
  const gone = () => new BridgeError('STALE_REF', `${ref} (${entry.role} ${JSON.stringify(entry.name)}) is no longer in the page`, { next: 'The page changed. Read it again with browser_ax.' });
  if (!frame) throw gone();
  const objectId = await objectOf(tab, frame, entry.backendNodeId);
  // Chrome still knows an element that the page has thrown away.
  if (!objectId || !(await callOnObject(tab, frame, objectId, inPage.isThere))) throw gone();
  const target = { ref, entry, frame, objectId, backendNodeId: entry.backendNodeId, role: entry.role, name: entry.name };
  if (looking) return target;

  const clickable = entry.axRole === 'clickable';
  const now = clickable ? {} : await described(tab, frame, entry.backendNodeId);
  const sameRole = clickable || now.axRole === entry.axRole;
  const sameName = sameRole && (clickable || SPOKEN.has(entry.axRole) || now.name === entry.name);
  if (!row && sameName && !entry.rowUnknown) {
    if (!entry.itself && !entry.inRow) return target;
    const around = entry.inRow;
    const rowObject = around && !around.partly && around.parts.length ? await objectOf(tab, frame, around.node) : null;
    const titleObject = around && around.title ? await objectOf(tab, frame, around.title.node) : null;
    if (!around || ((rowObject || (!around.parts.length && !around.partly)) && (titleObject || !around.title))) {
      const seen = await callOnObject(tab, frame, objectId, inPage.lettersAround, ...[rowObject, titleObject].map((id) => (id ? { objectId: id } : false)));
      const squeezed = (list) => list.join('').replace(/\s+/g, '').toLowerCase();
      const asBefore = ({ parts, labels, cut }, text) => !cut && text.words === squeezed(parts) && text.labels === squeezed(labels);
      if ((!entry.itself || asBefore(entry.itself, seen.own)) && (!rowObject || (seen.row && asBefore(around, seen.row))) && (!titleObject || asBefore(around.title, seen.title))) return target;
    }
  }

  // The quick look differs. Hidden words, slots and lists make it differ on a page that
  // did not change, so now compare what Chrome draws with what it drew before.
  const layout = await pageLayout(tab, frame);
  // Not being able to check is no permission.
  if (!layout) throw new BridgeError('PAGE_NOT_RESPONDING', `the page is too busy to make sure that ${ref} is still what you saw; nothing was sent to it`, { next: 'Wait a little and repeat the call.' });
  const drawn = layout.around(entry.backendNodeId);
  if (!drawn) throw new BridgeError('TARGET_HIDDEN', `${ref} (${entry.role} ${JSON.stringify(entry.name)}) is not visible now, and what stood around it has changed`, { next: 'It may sit in a closed menu or panel. Open that first, then read the tab again.' });
  // While a form is filled its own card may show hints and sums. The title stays, and the
  // cards that nobody touched stay as they were: a list that moves changes those as well.
  const ownDoing = (before, side) => {
    if (!filling || !side || before.head !== side.words.head) return false;
    const nowBy = new Map(drawn.cards().map((card) => [card.node, card]));
    return [...filling.cards].every(([node, card]) => filling.touched.has(node) || (nowBy.has(node) && identical(card, nowBy.get(node))));
  };
  const agrees = (before, side) => !before || Boolean(side && (identical(before, side.words) || ownDoing(before, side)));
  if (!row && sameName && !entry.rowUnknown && agrees(entry.itself, drawn.own) && agrees(entry.inRow, drawn.row)) return target;

  let wrong = '';
  if (row) {
    // The words speak for the row. What the button does has to be what the agent saw.
    const sameButton = clickable ? onlyNumbers(entry.itself.parts, drawn.own.words.parts) : sameRole && (now.name === entry.name || onlyNumbers([entry.name], [now.name]));
    const inBlock = (block, name = '') => (block ? spot(row, [...block.parts, ...block.labels, ...(block.lines || []), ...(block.title ? block.title.parts : []), name]) : null);
    const then = inBlock(entry.inRow || entry.itself, entry.name);
    let problem = entry.several && !then && entry.inRow && !entry.inRow.cut ? 'unseen' : rowProblem(then, spot(row, [...drawn.pieces(), now.name || '']), drawn.others().map((pieces) => spot(row, pieces)));
    if (problem === 'missing' && drawn.row && inBlock(drawn.row.words)) problem = 'beside';
    if (sameButton && !problem) return { ...target, name: clickable ? clip(drawn.own.text, 80) : now.name };
    wrong = !problem ? '' : ' ' + {
      missing: `${said(row)} is not there now.`, beside: `${said(row)} stands in the card beside it.`, unseen: `${said(row)} was not beside it when you saw it.`,
      other: `${said(row)} is part of another name now.`, several: `${said(row)} fits several rows here, so it does not tell them apart.`,
    }[problem];
  }

  const present = {
    ...entry, ...now, frame, backendNodeId: entry.backendNodeId, rowUnknown: undefined, asked: true,
    ...(clickable ? { name: clip(drawn.own.text, 80), itself: drawn.own.words } : {}),
    row: drawn.row ? drawn.row.text : undefined, near: drawn.row ? clip(drawn.row.text, 80) : undefined, inRow: drawn.row ? drawn.row.words : undefined, several: drawn.several,
  };
  // A clock or a price goes on changing; then a new reference alone would not help.
  const restless = entry.asked || Boolean(entry.inRow && present.inRow && onlyNumbers(entry.inRow.parts, present.inRow.parts)) || (entry.name !== present.name && onlyNumbers([entry.name], [present.name || '']));
  const { entries: [shown] } = await keepSnapshot(`${owner.id}|${tab.tabId}`, [present]);
  throw new BridgeError('STALE_REF', `${ref} changed: it was ${words(entry).trim()}${entry.row ? ` in ${JSON.stringify(clip(entry.row, 80))}` : ''}, now it is ${line(shown)}.${wrong}`, {
    next: `If this is still the element you want, use ${shown.ref}; otherwise read the tab again.${restless ? ' If its text never stands still, pass "row" as well: the words that tell it from the others, such as the name beside it. Then the rest may change.' : ''}`,
  });
}

// The cards of a form before it is filled: { cards: node -> words, touched }.
export async function cardsBefore(tab, targets) {
  const cards = new Map();
  for (const frame of new Set(targets.map((target) => target.frame))) {
    const layout = await pageLayout(tab, frame);
    for (const target of targets) if (target.frame === frame) for (const card of layout?.around(target.backendNodeId)?.cards() || []) cards.set(card.node, card);
  }
  return { cards, touched: new Set() };
}

export async function described(tab, frame, backendNodeId) {
  const { nodes } = await send(tab, 'Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: false }, frame);
  const node = nodes.find((item) => item.backendDOMNodeId === backendNodeId) || nodes[0] || {};
  return describe(node, roleOf(node), frame, 0, 'interactive');
}
