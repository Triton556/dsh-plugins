// The clipboard of an agent. The clipboard of the computer belongs to the user: what was
// copied there a minute ago must still be there, and an agent has no business reading it.
//
// Keys for copy, cut and paste are carried out as page events, not as key presses. What a
// "Copy" or "Paste" button of a page does goes through three hands:
//
//   hold      in the page, in place of Chrome's own functions: passes every call on. It
//             decides nothing and remembers nothing, so a page finds nothing to read there
//             and nothing to switch off
//   carry     beside the page, in the world of the extension, in the same frame: asks what
//             Chrome would ask (was there a click, may this frame use the clipboard) and
//             brings the content over
//   received  here: whose click was it, and what has this agent copied
//
// So a text is here the moment the page copies it, however late that is, also when the page
// leaves right afterwards. Nobody has to fetch it before the next step.
//
// The hold begins before the bridge gives a page the focus and ends with the debugger
// session. In between the user may work in the tab as well: a click counts as theirs when
// no step of the agent has run for a few seconds and the tab is in front.
//
// What this cannot reach: a page that was open before the agent came and has put Chrome's
// own function aside under another name.

import { current, send } from './debugger.js';
import { BridgeError } from './errors.js';
import { callInFrame } from './frames.js';
import { agentActs } from './new-tabs.js';
import { ownerOf } from './owners.js';
import { quietly, sleep } from './util.js';

const KEPT = 200000; // characters
const TOLD = 5000;
const BUSY_MS = 3000; // a page that does not answer by then is left alone; the step finds that out
// The name of the events between the page and the extension. A page that knew it could speak
// for the extension, so nobody can guess it.
const NAME = `dsh-${crypto.randomUUID()}`;

const clipboards = new Map(); // agent -> { text, html }
const clipboardOf = (agentId) => clipboards.get(agentId) || { text: '', html: '' };
export const forgetClipboard = (agentId) => clipboards.delete(agentId);

function keep(tab, agentId, { text = '', html = '' }) {
  clipboards.set(agentId, { text: String(text).slice(0, KEPT), html: String(html).slice(0, KEPT) });
  tab.copied = { text: String(text).slice(0, TOLD), at: Date.now() };
}

// For the answer to a step: what was copied in this tab and not told yet. A text that came
// after the step that asked for it has a name of its own. As the result of the next step it
// would be taken for something else, such as the link of the next customer.
export function takeCopied(tab, began) {
  const { copied } = tab;
  tab.copied = null;
  return copied && copied.text ? { [copied.at < began ? 'copiedLate' : 'copied']: copied.text } : {};
}

// --- the hold ------------------------------------------------------------

// Runs in the page itself, before its own scripts. The page can change everything around
// this later, so whatever the hold rests on is taken now.
function hold(name) {
  'use strict';
  const { addEventListener, dispatchEvent, Blob, Clipboard, ClipboardEvent, ClipboardItem, CustomEvent, DataTransfer, Document, DOMException, Promise } = globalThis;
  const { apply } = Reflect;
  const { toLowerCase } = String.prototype;
  const { get: detailOf } = Object.getOwnPropertyDescriptor(CustomEvent.prototype, 'detail');
  const waiting = { __proto__: null };
  let count = 0;
  const hear = (event) => { const { id, say, text } = apply(detailOf, event, []); const done = waiting[id]; delete waiting[id]; if (done) done(say, text); };
  const ask = (call, done) => {
    const id = count += 1;
    waiting[id] = done;
    apply(addEventListener, globalThis, [`${name}-answer`, hear]); // document.open() takes listeners away
    apply(dispatchEvent, globalThis, [new CustomEvent(name, { detail: { id, ...call } })]);
  };
  // "yes", "refused" or "native", at once. Where nobody hears the question nothing is allowed.
  const check = (kind) => { let answer = 'refused'; ask({ check: kind }, (say) => { answer = say; }); return answer; };
  const denied = () => new DOMException('Clipboard permission denied.', 'NotAllowedError');
  const held = (kind, native, pass) => { const may = check(kind); return may === 'native' ? native() : may === 'yes' ? pass() : Promise.reject(denied()); };
  const passOn = (call, native, result = () => undefined) => new Promise((resolve, reject) => {
    ask(call, (say, text) => { if (say === 'native') resolve(native()); else if (say === 'refused') reject(denied()); else resolve(result(text)); });
  });

  if (Clipboard) { // not on pages without https
    const own = Clipboard.prototype;
    const { writeText, write, readText, read } = own;
    Object.assign(own, {
      writeText(text) { const native = () => apply(writeText, this, [text]); return held('write', native, () => passOn({ text: `${text}` }, native)); },
      write(items) {
        const native = () => apply(write, this, [items]);
        const part = async (type) => { for (const item of items) if (item.types.includes(type)) return (await item.getType(type)).text(); return ''; };
        return held('write', native, async () => { const [text, html] = await Promise.all([part('text/plain'), part('text/html')]); return passOn({ text, html }, native); });
      },
      readText() { const native = () => apply(readText, this, []); return held('read', native, () => passOn({ read: true }, native, (text) => text)); },
      read(options) { const native = () => apply(read, this, [options]); return held('read', native, () => passOn({ read: true }, native, (text) => [new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }) })])); },
    });
  }

  const { execCommand } = Document.prototype;
  // The click was the user's after all: the same content goes the usual way.
  const give = (page, { text, html }) => {
    const fill = (event) => { event.stopImmediatePropagation(); event.preventDefault(); event.clipboardData.setData('text/plain', text); if (html) event.clipboardData.setData('text/html', html); };
    page.addEventListener('copy', fill, true);
    apply(execCommand, page, ['copy']);
    page.removeEventListener('copy', fill, true);
  };
  Object.assign(Document.prototype, {
    execCommand(command, ui, value) {
      const what = apply(toLowerCase, `${command}`, []);
      const may = what === 'copy' || what === 'cut' ? check('command') : 'native';
      if (may !== 'yes') return may === 'native' && apply(execCommand, this, [what, ui, value]);
      const from = this.activeElement || this.body;
      const data = new DataTransfer();
      const taken = !from.dispatchEvent(new ClipboardEvent(what, { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
      const copied = { text: '', html: '' };
      if (taken) Object.assign(copied, { text: data.getData('text/plain'), html: data.getData('text/html') });
      else if (typeof from.selectionStart === 'number') { if (from.type !== 'password') copied.text = from.value.slice(from.selectionStart, from.selectionEnd); }
      else {
        const selection = this.getSelection();
        const box = this.implementation.createHTMLDocument('').body;
        if (selection.rangeCount) box.append(selection.getRangeAt(0).cloneContents());
        Object.assign(copied, { text: `${selection}`, html: box.innerHTML });
      }
      if (!taken && !copied.text) return false;
      if (!taken && what === 'cut') apply(execCommand, this, ['delete']);
      ask(copied, (say) => { if (say === 'native') give(this, copied); });
      return true;
    },
  });
}

// Runs in every frame in the world of the extension, which the page can neither see nor
// change. `over` is 0 during the hold, and then the time from which clicks are the user's.
// What the last click of the agent brings after that is not let through.
function carry(name, over) {
  const CLICK_MS = 5000; // so long Chrome lets a page act on a click
  const here = globalThis.dshClipboard ||= {
    input: 0,
    touched(event) { if (event.isTrusted) here.input = Date.now(); },
    asked({ type, detail: { id, check, ...call } }) {
      const say = (answer) => dispatchEvent(new CustomEvent(`${type}-answer`, { detail: { id, ...answer } }));
      const free = here.over && (here.input > here.over || Date.now() - here.over > CLICK_MS);
      // Without an id the extension was reloaded or removed under the page.
      if (free || !chrome.runtime?.id) { say({ say: 'native' }); return; }
      if (here.over) { say({ say: 'refused' }); return; }
      if (!check) { chrome.runtime.sendMessage({ clipboard: call }).then((answer) => say(answer || { say: 'refused' }), () => say({ say: 'refused' })); return; }
      const { isActive } = navigator.userActivation;
      const allows = (feature) => document.featurePolicy.allowsFeature(feature);
      // Reading asks for a click in this very frame. A click also counts for the pages around
      // the frame it went to, and Chrome would ask the user before those read anything.
      const may = check === 'command' ? isActive : check === 'write' ? isActive && allows('clipboard-write') : Date.now() - here.input < CLICK_MS && allows('clipboard-read');
      say({ say: may ? 'yes' : 'refused' });
    },
  };
  here.over = over;
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, here.touched, true);
  addEventListener(name, here.asked);
}

const inEveryFrame = (tab, over) => quietly(() => chrome.scripting.executeScript({ target: { tabId: tab.tabId, allFrames: true }, func: carry, args: [NAME, over], injectImmediately: true }));

// Before a page gets the focus, and once more before every step, since frames come and go.
export async function holdClipboard(tab) {
  tab.clipboardIn ||= new Set(); // debugger sessions whose new documents are held from the start
  await Promise.all(['', ...tab.children.keys()].filter((sessionId) => !tab.clipboardIn.has(sessionId)).map(async (sessionId) => {
    tab.clipboardIn.add(sessionId);
    try { await send(tab, 'Page.addScriptToEvaluateOnNewDocument', { source: `(${hold})(${JSON.stringify(NAME)})`, runImmediately: true }, { sessionId, timeoutMs: BUSY_MS }); }
    catch { tab.clipboardIn.delete(sessionId); }
  }));
  await Promise.race([inEveryFrame(tab, 0), sleep(BUSY_MS)]);
}

export const freeClipboard = (tab) => { if (tab.clipboardIn) inEveryFrame(tab, agentActs(tab.tabId) ? Date.now() : 1); };

// Frames also come while a step waits, or while the user works in the tab.
export function watchFrames(tab) {
  let soon = null;
  tab.hearers.add((method) => {
    if (soon || !tab.clipboardIn || !/^(Page\.(frameAttached|frameNavigated|documentOpened)|Target\.attachedToTarget)$/.test(method)) return;
    soon = setTimeout(() => { soon = null; if (!tab.gone) holdClipboard(tab); }, 20);
  });
}

async function inFront(tabId) {
  const { active, windowId } = await chrome.tabs.get(tabId);
  return active && (await chrome.windows.get(windowId)).focused;
}

export async function received(tabId, call) {
  const tab = current(tabId);
  const agentId = tab && ownerOf(tabId);
  // The agent has just left, and this may still come from its click.
  if (!agentId) return { say: agentActs(tabId) ? 'refused' : 'native' };
  // A click that comes when no step runs was made by a person, and a person clicks only in
  // the tab in front. On a busy computer a click of the agent may arrive late, behind it.
  if (!agentActs(tabId) && await inFront(tabId)) return { say: 'native' };
  if (call.read) return { say: 'text', text: clipboardOf(agentId).text };
  keep(tab, agentId, call);
  return { say: 'kept' };
}

export function listenForCopies() {
  chrome.runtime.onMessage.addListener((message, sender, answer) => {
    if (sender.id !== chrome.runtime.id || !sender.tab || !message || !message.clipboard) return undefined;
    received(sender.tab.id, message.clipboard).then(answer, () => answer({ say: 'refused' }));
    return true; // the answer comes later
  });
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
    if (selection.rangeCount) {
      const box = document.createElement('div'); box.append(selection.getRangeAt(0).cloneContents());
      for (const link of box.querySelectorAll('a[href]')) link.setAttribute('href', link.href); // it goes to a page with another address
      html = box.innerHTML;
    }
  }
  if (cut && text && (inField ? !target.readOnly : target.isContentEditable)) document.execCommand('delete');
  return { text, html };
}

function put(text, html) {
  // What was copied comes from another site, and insertHTML would run its handlers in this
  // one. It is parsed in a document without scripts, and only what formats a text is built
  // anew from it. Chrome cleans a real paste as well.
  const FORMATS = new Set('a abbr b blockquote br caption cite code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i ins kbd li mark ol p pre q s small span strong sub sup table tbody td tfoot th thead tr u ul'.split(' '));
  const WITHOUT_CONTENT = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'title']);
  const build = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) to.append(node.data);
      if (!(node instanceof HTMLElement) || WITHOUT_CONTENT.has(node.localName)) continue;
      const made = FORMATS.has(node.localName) ? to.appendChild(to.ownerDocument.createElement(node.localName)) : to;
      build(node, made);
      if (made === to) continue;
      for (const name of ['colspan', 'rowspan']) if (/^\d+$/.test(node.getAttribute(name))) made.setAttribute(name, node.getAttribute(name));
      if (node.localName === 'a') { try { const { protocol, href } = new URL(node.getAttribute('href')); if (['http:', 'https:', 'mailto:'].includes(protocol)) made.setAttribute('href', href); } catch { /* no whole address */ } }
    }
    return to;
  };
  let clean = '';
  // A page with Trusted Types lets nobody parse HTML; the plain text is left for it.
  try { clean = html && build(new DOMParser().parseFromString(html, 'text/html').body, document.implementation.createHTMLDocument('').body).innerHTML; } catch { /* as above */ }

  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  const target = active || document.body;
  const data = new DataTransfer(); data.setData('text/plain', text); if (clean) data.setData('text/html', clean);
  if (!target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }))) return 'taken';
  if (clean && target.isContentEditable) return document.execCommand('insertHTML', false, clean) ? 'taken' : 'text';
  return target.isContentEditable || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && !target.readOnly) ? 'text' : 'nowhere';
}

export async function pressClipboard(tab, owner, what, frame) {
  if (what !== 'paste') { const copied = await callInFrame(tab, frame, take, what === 'cut'); if (copied.text) keep(tab, owner.id, copied); return; }
  const { text, html } = clipboardOf(owner.id);
  // Chrome would paste nothing and say nothing, and the agent would take the field for filled.
  if (!text && !html) throw new BridgeError('NOTHING_COPIED', clipboards.has(owner.id) ? 'what you copied last has no text, so nothing was pasted' : 'you have not copied anything, so nothing was pasted', { data: { settled: true } });
  if (await callInFrame(tab, frame, put, text, html) === 'text') await send(tab, 'Input.insertText', { text }, { sessionId: frame.sessionId });
}
