// Mouse and keyboard. Input is sent only after the target was checked, and
// `sending()` marks the moment after which a failure can no longer be called
// "nothing happened".

import { BridgeError } from './errors.js';
import { clipboardKey, pressClipboard } from './clipboard.js';
import { emulateFocus, send } from './debugger.js';
import { drawUntil } from './draw.js';
import { assertFrameAllowed, callInFrame, callOnObject, elementFrom, findInFrame, listFrames } from './frames.js';
import * as inPage from './in-page.js';
import { described } from './snapshot.js';
import { said, sleep } from './util.js';

const MODIFIERS = { ALT: 1, OPTION: 1, CTRL: 2, CONTROL: 2, META: 4, CMD: 4, COMMAND: 4, WIN: 4, SHIFT: 8 };
const KEYS = {
  ENTER: ['Enter', 'Enter', 13, '\r'], RETURN: ['Enter', 'Enter', 13, '\r'], TAB: ['Tab', 'Tab', 9], ESC: ['Escape', 'Escape', 27], ESCAPE: ['Escape', 'Escape', 27],
  BACKSPACE: ['Backspace', 'Backspace', 8], DELETE: ['Delete', 'Delete', 46], INSERT: ['Insert', 'Insert', 45], SPACE: [' ', 'Space', 32, ' '],
  UP: ['ArrowUp', 'ArrowUp', 38], DOWN: ['ArrowDown', 'ArrowDown', 40], LEFT: ['ArrowLeft', 'ArrowLeft', 37], RIGHT: ['ArrowRight', 'ArrowRight', 39],
  ARROWUP: ['ArrowUp', 'ArrowUp', 38], ARROWDOWN: ['ArrowDown', 'ArrowDown', 40], ARROWLEFT: ['ArrowLeft', 'ArrowLeft', 37], ARROWRIGHT: ['ArrowRight', 'ArrowRight', 39],
  HOME: ['Home', 'Home', 36], END: ['End', 'End', 35], PAGEUP: ['PageUp', 'PageUp', 33], PAGEDOWN: ['PageDown', 'PageDown', 34],
  PLUS: ['+', 'Equal', 187, '+'], COMMA: [',', 'Comma', 188, ','],
};
for (let i = 1; i <= 12; i += 1) KEYS[`F${i}`] = [`F${i}`, `F${i}`, 111 + i];
// The US layout, for keys pressed together with modifiers.
const SHIFTED = { 1: '!', 2: '@', 3: '#', 4: '$', 5: '%', 6: '^', 7: '&', 8: '*', 9: '(', 0: ')' };
const PUNCTUATION = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192] };
// macOS applies editing shortcuts in the menu, which CDP input does not reach.
const MAC_EDITING = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' };

const isMac = /Mac/i.test((globalThis.navigator && (navigator.platform || navigator.userAgent)) || '');

export function parseKeys(input, mac = isMac) {
  const combos = String(input || '').split(',').map((part) => part.trim()).filter(Boolean);
  if (!combos.length) throw new BridgeError('UNSUPPORTED_INPUT', 'no key was given', { next: 'Pass for example "ENTER", "MOD+A" or "TAB,TAB,ENTER". A comma or plus key is COMMA or PLUS.' });
  return combos.map((combo) => {
    const parts = combo === '+' ? ['PLUS'] : combo.split('+').map((part) => part.trim());
    const name = parts.pop();
    let modifiers = 0;
    for (const part of parts) {
      const bit = part.toUpperCase() === 'MOD' ? (mac ? 4 : 2) : MODIFIERS[part.toUpperCase()];
      if (!bit) throw new BridgeError('UNSUPPORTED_INPUT', `unknown modifier ${JSON.stringify(part)} in ${JSON.stringify(combo)}`, { next: 'Modifiers: MOD (Ctrl, or Cmd on a Mac), CTRL, ALT, SHIFT, META.' });
      modifiers |= bit;
    }
    const known = KEYS[name.toUpperCase()];
    if (known) return key(combo, known, modifiers, mac);
    if ([...name].length !== 1) throw new BridgeError('UNSUPPORTED_INPUT', `unknown key ${JSON.stringify(name)}`, { next: 'Named keys: ENTER, TAB, ESC, BACKSPACE, DELETE, INSERT, SPACE, UP, DOWN, LEFT, RIGHT, HOME, END, PAGEUP, PAGEDOWN, F1-F12. For text use browser_type.' });
    return character(combo, name, modifiers, mac);
  });
}

function key(combo, [value, code, virtual, text], modifiers, mac) {
  return { combo, key: value, code, virtual, modifiers, text: modifiers & ~8 ? undefined : text, commands: undefined, mac };
}

function character(combo, char, modifiers, mac) {
  const upper = char.toUpperCase();
  const letter = /^[a-z]$/i.test(char);
  const digit = /^[0-9]$/.test(char);
  const [code, virtual] = letter ? [`Key${upper}`, upper.charCodeAt(0)] : digit ? [`Digit${char}`, char.charCodeAt(0)] : PUNCTUATION[char] || ['', 0];
  const shifted = modifiers & 8 ? (digit ? SHIFTED[char] : upper) : letter && modifiers ? char.toLowerCase() : char;
  const command = mac && modifiers === 4 ? MAC_EDITING[char.toLowerCase()] : undefined;
  return { combo, key: shifted, code, virtual, modifiers, text: modifiers & ~8 ? undefined : shifted, commands: command ? [command] : undefined };
}

// Until a document is painted for the first time Chrome drops keys and clicks for it
// and still answers that they were delivered.
export async function readyForInput(tab, frame) {
  await emulateFocus(tab);
  if (!frame || !frame.loaderId) return;
  const key = `${frame.frameId}:${frame.loaderId}`;
  if (tab.painted.has(key)) return;
  await drawUntil(tab, callInFrame(tab, frame, inPage.painted));
  tab.painted.add(key);
}

async function press(tab, item, sessionId) {
  const common = { modifiers: item.modifiers, key: item.key, code: item.code, windowsVirtualKeyCode: item.virtual, nativeVirtualKeyCode: item.virtual };
  await send(tab, 'Input.dispatchKeyEvent', {
    ...common, type: item.text ? 'keyDown' : 'rawKeyDown',
    ...(item.text ? { text: item.text, unmodifiedText: item.text } : {}), ...(item.commands ? { commands: item.commands } : {}),
  }, { sessionId });
  await send(tab, 'Input.dispatchKeyEvent', { ...common, type: 'keyUp' }, { sessionId });
}

// `owner`: whose clipboard the keys for copy and paste use.
export async function pressKeys(tab, keys, sending, progress = () => {}, owner = { id: '' }, copied = () => {}) {
  const items = parseKeys(keys);
  let focus = await focusedFrame(tab);
  await readyForInput(tab, focus.frame);
  sending();
  const pressed = [];
  for (const [i, item] of items.entries()) {
    if (i) focus = await stillFocused(tab, focus, `pressed before: ${pressed.join(', ')}`);
    pressed.push(item.combo);
    progress(pressed);
    const clip = clipboardKey(item);
    if (clip) { const text = await pressClipboard(tab, owner, clip, focus.frame); if (text) copied(text); } else await press(tab, item, focus.sessionId);
  }
  return pressed;
}

// Keys go to the frame that holds the focus; a cross-site frame has its own
// session, and the top session does not pass keys on to it. The rules of the user
// hold for every frame, also for those that share the session of the page.
async function focusedFrame(tab) {
  const { frameNews } = tab;
  const { frames, closed } = await listFrames(tab);
  const states = await Promise.all(frames.map((frame) => callInFrame(tab, frame, inPage.focusedEditable).catch((error) => { if (error.code === 'DIALOG_OPEN' || error.code === 'TAB_CLOSED') throw error; return 'none'; })));
  const single = frames.length === 1 && !closed.length;
  const answer = (at, kind) => {
    assertFrameAllowed(tab, frames[at]);
    return { sessionId: frames[at].sessionId, kind, frame: frames[at], single, frameNews };
  };
  const at = states.findLastIndex((state) => state !== 'none' && state !== 'frame');
  if (at >= 0) return answer(at, states[at]);
  const outer = states.lastIndexOf('frame');
  if (outer < 0) return { sessionId: '', kind: 'none', frame: frames[0], single, frameNews };
  // The focus is in a frame that names no element: nothing in it is chosen, it did not
  // answer, or it is closed to agents and therefore in no list. Keys would reach it.
  const { sessionId, frameId } = frames[outer];
  const focused = await findInFrame(tab, frames[outer], inPage.focusedFrameElement);
  for (const inner of [...closed.filter((item) => item.sessionId === sessionId), ...frames.filter((item) => item.parent === frameId)]) {
    const owner = await send(tab, 'DOM.getFrameOwner', { frameId: inner.frameId }, { sessionId }).catch((error) => { if (error.code !== 'CHROME_ERROR') throw error; return {}; });
    if (!focused || owner.backendNodeId !== focused.backendNodeId) continue;
    if (inner.problem) throw inner.problem;
    return answer(frames.indexOf(inner), 'none');
  }
  return { sessionId, kind: 'none', frame: frames[outer], single, frameNews };
}

// A key may lead into another frame, which has rules and a session of its own, and may
// even bring that frame into the page. Asking again is needed only where there are, or
// have come, several.
async function stillFocused(tab, focus, done) {
  if (focus.single && focus.frameNews === tab.frameNews) return focus;
  try { return await focusedFrame(tab); } catch (error) {
    if (/^SITE_/.test(error.code)) throw new BridgeError(error.code, `the focus moved into another page part, and ${error.message}; ${done}`, { next: error.next, data: { settled: true } });
    throw error;
  }
}

// Types like a person: every character is a key press, so suggestions, masks and
// shortcuts react. Line breaks and tabs are put in as text: pressed as keys they
// would send a chat message or leave the field.
export async function typeText(tab, text, target, sending, progress = () => {}) {
  const clean = text.replace(/\r\n?/g, '\n');
  let sessionId;
  let kind;
  if (target) {
    await readyForInput(tab, target.frame);
    await callOnObject(tab, target.frame, target.objectId, inPage.checkTarget);
    kind = await callOnObject(tab, target.frame, target.objectId, inPage.focusForTyping);
    await callOnObject(tab, target.frame, target.objectId, inPage.hasFocus);
    sessionId = target.frame.sessionId;
  } else {
    const focused = await focusedFrame(tab);
    await readyForInput(tab, focused.frame);
    ({ sessionId, kind } = focused);
    if (!['line', 'text', 'rich'].includes(kind)) throw new BridgeError('NOT_FOCUSED', 'no text field has the focus, so the text would be lost', { next: 'Pass the ref of the field.' });
  }
  if (kind === 'line' && clean.includes('\n')) throw new BridgeError('UNSUPPORTED_INPUT', 'this field has one line, and the text has several', { next: 'Take the line breaks out. To press Enter after the text pass submit: true.' });
  sending();
  // A line break alone makes an editor forget its place in the text; inside a longer
  // text it becomes a paragraph.
  if (clean.length > 800 || (kind === 'rich' && clean.includes('\n'))) { await send(tab, 'Input.insertText', { text: clean }, { sessionId }); return; }
  let typed = 0;
  let focus = await focusedFrame(tab);
  for (const char of clean) {
    // Some fields pass the focus on by themselves, such as those for a code.
    const stays = !typed || (target && await callOnObject(tab, target.frame, target.objectId, inPage.hasFocus).then(() => true, (error) => { if (!['NOT_FOCUSED', 'CHROME_ERROR'].includes(error.code)) throw error; return false; }));
    if (!stays) { focus = await stillFocused(tab, focus, `typed before: ${typed} of ${clean.length} characters`); ({ sessionId } = focus); }
    if (char === '\n' || char === '\t') await send(tab, 'Input.insertText', { text: char }, { sessionId });
    else await press(tab, character(char, char, 0), sessionId);
    typed += char.length;
    progress(typed);
  }
}

export async function insertText(tab, text, sessionId) {
  await send(tab, 'Input.insertText', { text }, { sessionId });
}

export async function pressOne(tab, name, sessionId) {
  await press(tab, key(name, KEYS[name], 0), sessionId);
}

// --- mouse ---------------------------------------------------------------

export async function clickTarget(tab, target, { button = 'left', count = 1, modifiers = '' } = {}, sending, lookAgain = async () => {}) {
  const mask = String(modifiers).split('+').filter(Boolean).reduce((bits, name) => {
    const bit = name.trim().toUpperCase() === 'MOD' ? (isMac ? 4 : 2) : MODIFIERS[name.trim().toUpperCase()];
    if (!bit) throw new BridgeError('UNSUPPORTED_INPUT', `unknown modifier ${JSON.stringify(name)}`, { next: 'Modifiers: MOD, CTRL, ALT, SHIFT, META.' });
    return bits | bit;
  }, 0);
  await readyForInput(tab, target.frame);
  await callOnObject(tab, target.frame, target.objectId, inPage.checkTarget);
  const { sessionId } = target.frame;
  let { x, y } = await pointOn(tab, target);
  const around = await callOnObject(tab, target.frame, target.objectId, inPage.surroundings);
  sending();
  // The arriving mouse can move things: a menu it leaves closes, and the page below
  // slides up. So look again before pressing.
  for (let i = 0; i < 3; i += 1) {
    await drawUntil(tab, send(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: mask }, { sessionId }));
    if (await redrawnInPlace(tab, target, x, y, around)) break;
    // The row may have got another content in the same place.
    await lookAgain().catch((error) => { throw notPressed(error); });
    const again = await pointOn(tab, target).catch((error) => { throw notPressed(error); });
    if (again.x === x && again.y === y) break;
    ({ x, y } = again);
  }
  for (let n = 1; n <= count; n += 1) {
    const press = { x, y, button, modifiers: mask, clickCount: n };
    if (!sessionId) tab.recording?.mark(x, y);
    await send(tab, 'Input.dispatchMouseEvent', { ...press, type: 'mousePressed', buttons: { left: 1, right: 2, middle: 4 }[button] }, { sessionId });
    await send(tab, 'Input.dispatchMouseEvent', { ...press, type: 'mouseReleased', buttons: 0 }, { sessionId });
  }
}

// Some pages draw a button anew when the mouse comes over it. It is used only when the
// button there now has the same role and name, and nothing around it changed.
async function redrawnInPlace(tab, target, x, y, around) {
  if (await callOnObject(tab, target.frame, target.objectId, inPage.isThere)) return false;
  const { cssVisualViewport: visual } = await send(tab, 'Page.getLayoutMetrics', {}, target.frame);
  const hit = await nodeAt(tab, target, x + visual.pageX, y + visual.pageY);
  const again = hit && hit.objectId && await elementFrom(tab, target.frame, target.objectId, inPage.sameAgain, { objectId: hit.objectId }, around);
  if (again) {
    const { axRole, name } = await described(tab, target.frame, again.backendNodeId);
    if (axRole === target.entry.axRole && name === target.name) return true;
  }
  throw notPressed(new BridgeError('STALE_REF', `${target.ref} (${target.role} ${JSON.stringify(target.name)}) was replaced when the mouse came over it; nothing was pressed`, { next: 'Read the tab again with browser_ax.' }));
}

// Only the mouse has moved so far, so this is still a refusal, not an unknown outcome.
function notPressed(error) {
  if (error instanceof BridgeError && ['TARGET_COVERED', 'TARGET_HIDDEN', 'STALE_REF', 'PAGE_NOT_RESPONDING'].includes(error.code)) error.data = { ...error.data, applied: false };
  return error;
}

export async function hoverTarget(tab, target, sending) {
  await readyForInput(tab, target.frame);
  const { x, y } = await pointOn(tab, target);
  sending();
  await drawUntil(tab, send(tab, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: 0 }, target.frame));
}

// A point inside the element where a click really lands on it.
export async function pointOn(tab, target) {
  await send(tab, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: target.backendNodeId }, target.frame).catch((error) => {
    if (error.code !== 'CHROME_ERROR') throw error;
  });
  let result = await tryPoints(tab, target);
  if (!result.point) {
    // A sticky header may cover the edge the element was scrolled to.
    await callOnObject(tab, target.frame, target.objectId, inPage.centerTarget);
    result = await tryPoints(tab, target, true);
  }
  if (result.point) return result.point;
  if (!result.seen) {
    throw new BridgeError('TARGET_HIDDEN', `${target.ref} (${target.role} ${JSON.stringify(target.name)}) has no visible area`, { next: 'It may sit in a closed menu or panel. Open that first, then read the tab again.' });
  }
  throw new BridgeError('TARGET_COVERED', `${target.ref} (${target.role} ${JSON.stringify(target.name)}) is covered by ${result.cover}`, { next: 'Close or scroll away what covers it, then try again.' });
}

async function tryPoints(tab, target, last = false) {
  const named = NAMED_ENTRIES.has(target.entry.axRole) && await onItsName(tab, target, { linked: true });
  if (named) return { point: named, seen: true };
  const quads = await stableQuads(tab, target);
  const { cssLayoutViewport: view, cssVisualViewport: visual } = await send(tab, 'Page.getLayoutMetrics', {}, target.frame);
  let cover = 'another element';
  let seen = false;
  const inner = []; // points where a part of the element takes the click
  let blocked = false; // something that does not belong to the element lies over it
  let tried = 0;
  for (const quad of quads) {
    const xs = [quad[0], quad[2], quad[4], quad[6]];
    const ys = [quad[1], quad[3], quad[5], quad[7]];
    const left = Math.max(Math.min(...xs), 0), right = Math.min(Math.max(...xs), view.clientWidth);
    const top = Math.max(Math.min(...ys), 0), bottom = Math.min(Math.max(...ys), view.clientHeight);
    if (right - left < 1 || bottom - top < 1) continue;
    seen = true;
    // The middle first; when something of its own sits there, the edges.
    for (const [fx, fy] of [[0.5, 0.5], [0.12, 0.5], [0.88, 0.5], [0.5, 0.15], [0.5, 0.85], [0.06, 0.12], [0.94, 0.88]]) {
      const point = { x: Math.floor(left + (right - left) * fx), y: Math.floor(top + (bottom - top) * fy) };
      tried += 1;
      // Hit testing counts from the top of the document, input from the viewport.
      const hit = await hitAt(tab, target, point.x + visual.pageX, point.y + visual.pageY);
      if (hit.ok) {
        const above = await coveredFrame(tab, target.frame, point);
        if (!above) return { point, seen };
        cover = above;
        blocked = true;
        break;
      }
      if (hit.inner) inner.push({ point, by: hit.inner }); else if (!hit.behind) blocked = true;
      if (fx === 0.5 && fy === 0.5) cover = hit.cover;
    }
  }
  // One single part fills the whole element: then using it is using the element. At the
  // first look every point has to say so.
  if (inner.length && !blocked && (last || inner.length === tried) && inner.every(({ by }) => by === inner[0].by) && !(await coveredFrame(tab, target.frame, inner[0].point))) return { point: inner[0].point, seen };
  if (!last) return { point: null, seen, cover };
  const point = await onItsName(tab, target, { bring: true });
  return point ? { point, seen } : { point: null, seen, cover };
}

// The entries of a menu, a tree or a row of tabs hold links, buttons and other entries.
// A person uses such an entry by its name.
const NAMED_ENTRIES = new Set(['tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem']);

async function onItsName(tab, target, how) {
  const ask = (...args) => callOnObject(tab, target.frame, target.objectId, inPage.ownName, target.name, ...args);
  const spot = await ask(how);
  const [quad, ...more] = spot ? await stableQuads(tab, target) : [];
  if (!quad || more.length) return null;
  const { cssLayoutViewport: view, cssVisualViewport: visual } = await send(tab, 'Page.getLayoutMetrics', {}, target.frame);
  const [left, top] = [Math.min(quad[0], quad[6]), Math.min(quad[1], quad[3])];
  const [right, bottom] = [Math.max(quad[2], quad[4]), Math.max(quad[5], quad[7])];
  const point = { x: Math.floor(left + (right - left) * spot[0]), y: Math.floor(top + (bottom - top) * spot[1]) };
  if (point.x < 0 || point.y < 0 || point.x >= view.clientWidth || point.y >= view.clientHeight) return null;
  const node = await nodeAt(tab, target, point.x + visual.pageX, point.y + visual.pageY);
  if (!node || !node.objectId || !(await ask({ linked: Boolean(how.linked) }, { objectId: node.objectId }))) return null;
  return await coveredFrame(tab, target.frame, point) ? null : point;
}

async function stableQuads(tab, target) {
  let last = '';
  for (let i = 0; i < 12; i += 1) {
    let quads = [];
    try { ({ quads } = await send(tab, 'DOM.getContentQuads', { backendNodeId: target.backendNodeId }, target.frame)); }
    catch (error) { if (error.code !== 'CHROME_ERROR') throw error; }
    const now = JSON.stringify(quads);
    if (now === last) return quads;
    last = now;
    await sleep(40);
  }
  return JSON.parse(last);
}

// The node at a point of the document: { backendNodeId, objectId }.
async function nodeAt(tab, target, x, y) {
  let node;
  try { node = await send(tab, 'DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false }, target.frame); }
  catch (error) { if (error.code !== 'CHROME_ERROR') throw error; return null; }
  try {
    // Both nodes must come from the same JavaScript world to be compared. A node of
    // another frame cannot be resolved there, and it is not our target either.
    const executionContextId = tab.worlds.get(`${target.frame.sessionId}:${target.frame.frameId}:${target.frame.loaderId}`);
    const { object } = await send(tab, 'DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId }, target.frame);
    return { backendNodeId: node.backendNodeId, objectId: object.objectId };
  } catch (error) { if (error.code !== 'CHROME_ERROR') throw error; }
  return { backendNodeId: node.backendNodeId };
}

async function hitAt(tab, target, x, y) {
  const node = await nodeAt(tab, target, x, y);
  if (!node) return { ok: false, cover: 'something outside the page' };
  let answer = 'no';
  if (node.objectId) {
    try { answer = await callOnObject(tab, target.frame, target.objectId, inPage.reaches, { objectId: node.objectId }); }
    catch (error) { if (error.code !== 'CHROME_ERROR') throw error; }
  }
  if (answer === 'yes') return { ok: true };
  return { ok: false, ...(answer === 'behind' ? { behind: true } : answer !== 'no' ? { inner: answer } : {}), cover: await nameOfNode(tab, target.frame, node.backendNodeId) };
}

async function nameOfNode(tab, frame, backendNodeId) {
  try {
    const { nodes } = await send(tab, 'Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: true }, frame);
    // What lies over it is the dialog, not the field in it that happens to be there.
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const own = nodes.find((node) => node.backendDOMNodeId === backendNodeId);
    for (let node = own; node; node = byId.get(node.parentId)) if (/dialog$/.test(node.role?.value || '') && !node.ignored) return `${node.role.value}${node.name?.value ? ` ${said(node.name.value)}` : ''}`;
    const named = nodes.find((node) => !node.ignored && node.name && node.name.value && node.role.value !== 'RootWebArea');
    if (named) return `${named.role.value} ${said(named.name.value)}`;
    const { node } = await send(tab, 'DOM.describeNode', { backendNodeId }, frame);
    const attributes = node.attributes || [];
    const of = (name) => { const i = attributes.indexOf(name); return i >= 0 && i % 2 === 0 ? attributes[i + 1] : ''; };
    const about = [of('id') && `id ${said(of('id'), 40)}`, of('class') && `class ${said(of('class'), 60)}`].filter(Boolean).join(', ');
    return `a ${node.nodeName.toLowerCase()} element${about ? ` (${about})` : ''}`;
  } catch (error) {
    if (error.code === 'CHROME_ERROR') return 'another element';
    throw error;
  }
}

// For a cross-site frame, checks in every parent that nothing lies over the frame.
async function coveredFrame(tab, frame, point) {
  let { sessionId } = frame;
  let { x, y } = point;
  while (sessionId) {
    const child = tab.children.get(sessionId);
    if (!child) return null;
    const parent = { sessionId: child.parent };
    const { backendNodeId } = await send(tab, 'DOM.getFrameOwner', { frameId: child.frameId }, parent);
    const { quads: [quad] } = await send(tab, 'DOM.getContentQuads', { backendNodeId }, parent);
    if (!quad) return 'its own frame, which is hidden';
    x += quad[0];
    y += quad[1];
    const { cssVisualViewport: visual } = await send(tab, 'Page.getLayoutMetrics', {}, parent);
    let hit;
    try { hit = await send(tab, 'DOM.getNodeForLocation', { x: Math.round(x + visual.pageX), y: Math.round(y + visual.pageY) }, parent); }
    catch (error) { if (error.code !== 'CHROME_ERROR') throw error; return 'the edge of the page'; }
    if (hit.backendNodeId !== backendNodeId) return nameOfNode(tab, parent, hit.backendNodeId);
    sessionId = child.parent;
  }
  return null;
}
