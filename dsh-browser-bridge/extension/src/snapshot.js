// The page as a short outline with references the agent can act on.
//
// A reference such as s3e14 belongs to snapshot 3 of this tab for this agent. It
// stays valid while the document, the element, its role and its name are the same,
// and while it stands in the same row (same.js), so a whole form can be filled from
// one snapshot.

import { BridgeError } from './errors.js';
import { send } from './debugger.js';
import { callOnObject, listFrames, objectOf } from './frames.js';
import * as inPage from './in-page.js';
import { sameThing } from './same.js';
import { clip, quietly } from './util.js';

const KEEP = 12;           // snapshots remembered per agent and tab; each action adds one
const CHANGES_SHOWN = 30;
const NEW_PAGE_SHOWN = 40; // a page with no more than this is shown with its texts
const DEFAULT_LIMIT = 250;
const MAX_LIMIT = 1500;
const OPTIONS_SHOWN = 12;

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
  const root = ref ? await resolveRef(tab, owner, ref) : null;
  const { entries, skipped } = await readTab(tab, mode, root);
  if (!root) views.set(key, known(mode === 'content' ? entries : (await readTab(tab, 'content', null)).entries));
  const snapshot = await keepSnapshot(key, query ? search(entries, query) : entries);
  return { ...page(snapshot, 0, size), ...(skipped.length ? { unreadFrames: skipped } : {}) };
}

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
  store.set(key, [...(store.get(key) || []), snapshot].slice(-KEEP));
  return snapshot;
}

const identity = (entry) => `${entry.frame.frameId}:${entry.frame.loaderId}:${entry.backendNodeId}`;
// Focus moves with every action; that is not news.
const words = (entry) => line({ ...entry, ref: '', depth: 0, near: undefined, states: { ...entry.states, focused: undefined } });
const known = (entries) => new Map(entries.filter((entry) => entry.backendNodeId).map((entry) => [identity(entry), words(entry)]));

// What an action changed, compared with what the agent saw last. It spares the
// agent from reading the whole page again after every step.
export async function changesSince(tab, owner, { newPage = false } = {}) {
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
  const changed = entries.filter((entry) => seen.get(identity(entry)) !== words(entry));
  const gone = [...seen].filter(([id]) => !now.has(id)).map(([, text]) => text.trim());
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

  const visit = async (node, level, spoken) => {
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
  if (!layout) return;
  if (mode !== 'full' && !from) mergeClickable(entries, start, layout, frame, mode);
  const own = entries.slice(start).filter((entry) => entry.frame === frame);
  for (const entry of own) {
    if (!ACTIONABLE.has(entry.axRole) && entry.axRole !== 'clickable') continue;
    const { row } = layout.around(entry.backendNodeId) || {};
    if (row) Object.assign(entry, { row: row.text, inRow: row.words });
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
    states, depth, frame, backendNodeId: node.backendDOMNodeId, ...(url ? { href: clip(url, 120) } : {}),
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
  try { captured = await send(tab, 'DOMSnapshot.captureSnapshot', { computedStyles: ['cursor'] }, { sessionId: frame.sessionId, timeoutMs: 8000 }); }
  catch (error) { if (error.code === 'CHROME_ERROR' || error.code === 'PAGE_NOT_RESPONDING') return null; throw error; }
  const { strings, documents } = captured;
  const document = documents.find((item) => strings[item.frameId] === frame.frameId) || null;
  if (!document) return null;
  const { nodes, layout } = document;
  const cursor = new Map(layout.nodeIndex.map((index, i) => [index, strings[layout.styles[i][0]]]));
  const listens = new Set((nodes.isClickable && nodes.isClickable.index) || []);
  const parentOf = nodes.parentIndex;
  const order = new Map(nodes.backendNodeId.map((id, i) => [id, i]));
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
  // The same as a list, one item per piece of text: what same.js compares. One
  // object per element, shared by everything that stands in it.
  const words = new Map();
  const wordsOf = (root) => {
    if (words.has(root)) return words.get(root);
    const found = { parts: [], cut: false };
    let length = 0;
    for (let i = root + 1; i < parentOf.length && parentOf[i] >= root; i += 1) {
      if (nodes.nodeType[i] !== 3 || !cursor.has(i)) continue;
      const text = clip(strings[nodes.nodeValue[i]] || '', 200);
      if (!text) continue;
      if (length > 600) { found.cut = true; break; }
      found.parts.push(text);
      length += text.length;
    }
    words.set(root, found);
    return found;
  };
  const beside = (index) => () => {
    const list = [];
    for (let i = parentOf[index] + 1; i < parentOf.length && parentOf[i] >= parentOf[index]; i += 1) {
      if (i !== index && parentOf[i] === parentOf[index] && nodes.nodeName[i] === nodes.nodeName[index]) list.push(wordsOf(i).parts);
    }
    return list;
  };
  const isLabel = (index) => strings[nodes.nodeName[index]] === 'LABEL';
  // The row, list item or card around an element, as text.
  const rowTags = new Set(['LI', 'TR', 'ARTICLE']);
  const rowRoles = new Set(['row', 'listitem', 'option', 'article']);
  const roleAt = (index) => {
    const pairs = nodes.attributes[index] || [];
    for (let i = 0; i < pairs.length; i += 2) if (strings[pairs[i]] === 'role') return strings[pairs[i + 1]];
    return '';
  };
  // An element and its row: { text, words, others() } each. Null when it is not drawn.
  const about = (index) => ({ text: textOf(index, 200), words: wordsOf(index), others: beside(index) });
  const around = (backendNodeId) => {
    const at = order.get(backendNodeId);
    if (at === undefined || !cursor.has(at)) return null;
    for (let i = parentOf[at]; i >= 0; i = parentOf[i]) {
      if ((rowTags.has(strings[nodes.nodeName[i]]) || rowRoles.has(roleAt(i))) && wordsOf(i).parts.length) return { own: about(at), row: about(i) };
    }
    return { own: about(at), row: null };
  };
  return { order, parentOf, candidates, backend: nodes.backendNodeId, textOf, wordsOf, isLabel, around };
}

function mergeClickable(entries, start, found, frame, mode) {
  const { order, parentOf, candidates, backend, textOf, wordsOf, isLabel } = found;
  const own = entries.slice(start).filter((entry) => entry.frame === frame && order.has(entry.backendNodeId));
  const actionable = new Set(own.filter((entry) => ACTIONABLE.has(entry.axRole)).map((entry) => order.get(entry.backendNodeId)));
  const inside = (index, set) => { for (let i = index; i >= 0; i = parentOf[i]) if (set.has(i)) return true; return false; };
  const holds = new Map();
  for (const index of actionable) for (let i = parentOf[index]; i >= 0; i = parentOf[i]) holds.set(i, (holds.get(i) || 0) + 1);

  const added = [];
  const chosen = new Set();
  for (const index of candidates.sort((a, b) => a - b)) {
    // Inside a real button, or a wrapper that only collects the clicks of many.
    if (inside(index, actionable) || (holds.get(index) || 0) > 3 || inside(parentOf[index], chosen)) continue;
    if (isLabel(index) && holds.has(index)) continue; // its field is listed already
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
export async function resolveRef(tab, owner, ref, { told = false } = {}) {
  const entry = find(owner, tab.tabId, ref);
  if (!entry.backendNodeId) throw new BridgeError('INVALID_REF', `${ref} has no element behind it`, { next: 'Use the element next to it.' });
  const { frames } = await listFrames(tab);
  const frame = frames.find((item) => item.frameId === entry.frame.frameId && item.loaderId === entry.frame.loaderId);
  const gone = () => new BridgeError('STALE_REF', `${ref} (${entry.role} ${JSON.stringify(entry.name)}) is no longer in the page`, { next: 'The page changed. Read it again with browser_ax.' });
  if (!frame) throw gone();
  const objectId = await objectOf(tab, frame, entry.backendNodeId);
  if (!objectId) throw gone();
  // `told`: the agent sees the present text now, so a number that goes on running
  // does not make the new reference stale again.
  const changed = async (now) => {
    const snapshot = await keepSnapshot(`${owner.id}|${tab.tabId}`, [{ ...now, near: now.row && clip(now.row, 80), told: true }]);
    const [shown] = snapshot.entries;
    return new BridgeError('STALE_REF', `${ref} changed: it was ${words(entry).trim()}${entry.row ? ` in ${JSON.stringify(clip(entry.row, 80))}` : ''}, now it is ${line(shown)}`, {
      next: `If this is still the element you want, use ${shown.ref}; otherwise read the tab again.`,
    });
  };
  if (entry.axRole !== 'clickable') {
    const { nodes } = await send(tab, 'Accessibility.getPartialAXTree', { backendNodeId: entry.backendNodeId, fetchRelatives: false }, frame);
    const now = nodes.find((node) => node.backendDOMNodeId === entry.backendNodeId) || nodes[0];
    const role = now ? roleOf(now) : '';
    const name = now ? nameOf(now) : '';
    if (role !== entry.axRole || (!SPOKEN.has(entry.axRole) && name !== entry.name)) throw await changed({ ...describe(now || {}, role, frame, 0, 'interactive'), row: entry.row, inRow: entry.inRow });
  }
  if (entry.itself || entry.inRow) {
    const seen = await callOnObject(tab, frame, objectId, inPage.lettersAround);
    const letters = (text) => text.replace(/\s+/g, '').toLowerCase();
    const asBefore = ({ parts, cut }, text) => (cut ? text.startsWith(letters(parts.join(''))) : text === letters(parts.join('')));
    // The quick look failed. Hidden words, slots and lists make it fail on a page that
    // did not change, so now compare what Chrome draws with what it drew before.
    if ((entry.itself && !asBefore(entry.itself, seen.own)) || (entry.inRow && !asBefore(entry.inRow, seen.row))) {
      const layout = await pageLayout(tab, frame);
      const now = layout && layout.around(entry.backendNodeId);
      const same = (before, after) => after && sameThing(before.parts, after.words.parts, after.others(), { cut: before.cut || after.words.cut, told: told || entry.told });
      if (now && ((entry.itself && !same(entry.itself, now.own)) || (entry.inRow && !same(entry.inRow, now.row)))) {
        throw await changed({
          ...entry, ...(entry.itself ? { name: clip(now.own.text, 80), itself: now.own.words } : {}),
          row: now.row ? now.row.text : undefined, inRow: now.row ? now.row.words : undefined,
        });
      }
      // The other references into this row start from its present text.
      if (now && entry.itself) Object.assign(entry.itself, now.own.words);
      if (now && entry.inRow && now.row) Object.assign(entry.inRow, now.row.words);
    }
  }
  return { ref, entry, frame, objectId, backendNodeId: entry.backendNodeId, role: entry.role, name: entry.name };
}
