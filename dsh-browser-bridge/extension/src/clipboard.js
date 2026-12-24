// The clipboard of an agent. The clipboard of the computer belongs to the user: what was
// copied there a minute ago must still be there, and an agent has no business reading it.
//
// - Copy, cut and paste by keys are carried out as page events, not as key presses.
// - What a "Copy" button of a page would put into the clipboard is caught in the page and
//   told to the agent; a "Paste" button gets what the agent copied last.
//
// The page functions are replaced only while an agent works in the tab: every step holds
// them for HOLD_MS. After that the user copies in the same tab as always. Frames of other
// sites have sessions of their own and are held as well; a frame of another address in the
// same process is held for HOLD_MS after it was loaded.

import { send } from './debugger.js';
import { callInFrame } from './frames.js';
import { quietly } from './util.js';

const HOLD_MS = 15000;
const KEPT = 200000; // characters

const kept = new Map(); // owner -> { text, html }
export const forgetClipboard = (owner) => kept.delete(owner);
export const clipboardOf = (owner) => kept.get(owner.id) || { text: '', html: '' };
const keep = (owner, { text = '', html = '' }) => kept.set(owner.id, { text: text.slice(0, KEPT), html: html.slice(0, KEPT) });

// Runs in the page itself, before its own scripts.
function guard(holdMs) {
  const key = Symbol.for('dsh-browser-bridge.clipboard');
  if (window[key]) return;
  const state = { until: Date.now() + holdMs, copied: null, text: '' };
  Object.defineProperty(window, key, { value: state });
  const held = () => Date.now() < state.until;
  const own = window.Clipboard && Clipboard.prototype;
  if (own) {
    const { writeText, write, readText, read } = own;
    own.writeText = function writeTextHeld(text) { if (!held()) return writeText.call(this, text); state.copied = { text: String(text) }; return Promise.resolve(); };
    own.write = function writeHeld(items) {
      if (!held()) return write.call(this, items);
      const part = async (type) => { for (const item of items) if (item.types.includes(type)) return (await item.getType(type)).text(); return ''; };
      return Promise.all([part('text/plain'), part('text/html')]).then(([text, html]) => { state.copied = { text, html }; });
    };
    own.readText = function readTextHeld() { return held() ? Promise.resolve(state.text) : readText.call(this); };
    own.read = function readHeld() { return held() ? Promise.resolve([new ClipboardItem({ 'text/plain': new Blob([state.text], { type: 'text/plain' }) })]) : read.call(this); };
  }
  const { execCommand } = Document.prototype;
  Document.prototype.execCommand = function execCommandHeld(command, ...rest) {
    if (!held() || !/^(copy|cut)$/i.test(command)) return execCommand.call(this, command, ...rest);
    const data = new DataTransfer(); const active = this.activeElement || this.body;
    const taken = !active.dispatchEvent(new ClipboardEvent(command.toLowerCase(), { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
    const field = active.selectionStart !== undefined && active.selectionStart !== null && active.type !== 'password' ? active.value.slice(active.selectionStart, active.selectionEnd) : '';
    state.copied = taken ? { text: data.getData('text/plain'), html: data.getData('text/html') } : { text: field || String(this.getSelection()) };
    return true;
  };
}

function hold(until, text) {
  const key = Symbol.for('dsh-browser-bridge.clipboard'); const seen = [];
  const each = (view) => { try { const state = view[key]; if (state) { state.until = until; state.text = text; state.copied = null; } for (let i = 0; i < view.frames.length; i += 1) if (!seen.includes(view.frames[i])) { seen.push(view.frames[i]); each(view.frames[i]); } } catch { /* a frame of another address */ } };
  each(window);
}

function collect() {
  const key = Symbol.for('dsh-browser-bridge.clipboard'); let found = null;
  const each = (view) => { try { const state = view[key]; if (state && state.copied) { found = state.copied; state.copied = null; } for (let i = 0; i < view.frames.length; i += 1) each(view.frames[i]); } catch { /* a frame of another address */ } };
  each(window);
  return found;
}

const sessionsOf = (tab) => ['', ...tab.children.keys()];
const inPage = (tab, sessionId, fn, ...args) => quietly(() => send(tab, 'Runtime.evaluate', { expression: `(${fn})(${args.map((arg) => JSON.stringify(arg)).join(',')})`, returnByValue: true }, { sessionId, timeoutMs: 3000 }));

// Before a step. A page that is too busy to answer is left alone; the step finds that out.
export async function holdClipboard(tab, owner) {
  tab.clipboardIn ||= new Set();
  const { text } = clipboardOf(owner);
  await Promise.all(sessionsOf(tab).map(async (sessionId) => {
    if (!tab.clipboardIn.has(sessionId)) {
      const done = await quietly(() => send(tab, 'Page.addScriptToEvaluateOnNewDocument', { source: `(${guard})(${HOLD_MS})`, runImmediately: true }, { sessionId, timeoutMs: 3000 }));
      if (done) tab.clipboardIn.add(sessionId);
    }
    await inPage(tab, sessionId, hold, Date.now() + HOLD_MS, text);
  }));
}

// After a step: what a page wanted to put into the clipboard.
export async function copiedBy(tab, owner) {
  const answers = await Promise.all(sessionsOf(tab).map((sessionId) => inPage(tab, sessionId, collect)));
  const copied = answers.map((answer) => answer && answer.result && answer.result.value).find(Boolean);
  if (copied) keep(owner, copied);
  return copied ? copied.text : undefined;
}

// --- keys ----------------------------------------------------------------

export function clipboardKey({ key, modifiers }) {
  const main = modifiers & 6 && !(modifiers & 1); // Ctrl or Cmd, not with Alt
  const name = String(key).toLowerCase();
  if (main && name === 'c' && !(modifiers & 8)) return 'copy';
  if (main && name === 'x' && !(modifiers & 8)) return 'cut';
  if (main && name === 'v') return 'paste';
  if (name === 'insert') return main ? 'copy' : modifiers === 8 ? 'paste' : null;
  return name === 'delete' && modifiers === 8 ? 'cut' : null;
}

function take(cut) {
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  const target = active || document.body;
  if (target.type === 'password') return { text: '' };
  const data = new DataTransfer();
  if (!target.dispatchEvent(new ClipboardEvent(cut ? 'cut' : 'copy', { clipboardData: data, bubbles: true, cancelable: true, composed: true }))) return { text: data.getData('text/plain'), html: data.getData('text/html') };
  const inField = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
  let text = ''; let html = '';
  if (inField) { try { text = target.value.slice(target.selectionStart, target.selectionEnd); } catch { text = target.value; } }
  else {
    const selection = getSelection(); text = String(selection);
    if (selection.rangeCount) { const box = document.createElement('div'); box.append(selection.getRangeAt(0).cloneContents()); html = box.innerHTML; }
  }
  if (cut && text && (inField ? !target.readOnly : target.isContentEditable)) document.execCommand('delete');
  return { text, html };
}

function put(text, html) {
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  const target = active || document.body;
  const data = new DataTransfer(); data.setData('text/plain', text); if (html) data.setData('text/html', html);
  if (!target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }))) return 'taken';
  if (html && target.isContentEditable) return document.execCommand('insertHTML', false, html) ? 'taken' : 'text';
  return target.isContentEditable || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && !target.readOnly) ? 'text' : 'nowhere';
}

// Returns what was copied, for "copy" and "cut".
export async function pressClipboard(tab, owner, what, frame) {
  if (what !== 'paste') { const copied = await callInFrame(tab, frame, take, what === 'cut'); if (copied.text) keep(owner, copied); return copied.text; }
  const { text, html } = clipboardOf(owner);
  if (text && await callInFrame(tab, frame, put, text, html) === 'text') await send(tab, 'Input.insertText', { text }, { sessionId: frame.sessionId });
  return undefined;
}
