// Comments of the user on a page: the button of the extension, a click on a place, a few
// words. They wait here until DSH shows them beside the message box (plugin/client.js).
//
// No debugger and no agent takes part, so Chrome shows no bar, and the picker works on
// every ordinary page. The user points at one thing and says something about it; that is
// their own act, so it also works on sites that are closed to agents. Nothing but that one
// thing leaves the page, and never the value of a field.

import { BridgeError } from '../errors.js';
import { quietly, sleep } from '../util.js';

const KEPT = 50;

const read = async () => (await chrome.storage.session.get('comments')).comments || [];
// One after the other: two quick comments must not write over each other.
let last = Promise.resolve();
const change = (fn) => { last = last.then(async () => { const list = fn(await read()); await chrome.storage.session.set({ comments: list }); return list; }, () => change(fn)); return last; };

const clip = (value, size) => String(value ?? '').slice(0, size);

const pickers = new Map(); // tabId -> { port, writing }: pages where the picker is open

// The picker takes every click on its page, those of an agent too. So it goes when an agent
// acts there, unless the user is in the middle of a comment: that is not thrown away.
export async function makeWay(tabId) {
  const picker = pickers.get(tabId);
  if (!picker) return;
  if (picker.writing) throw new BridgeError('USER_COMMENTING', 'the user is writing a comment on this page', { next: 'Wait a moment and repeat the call, or work in another tab.' });
  pickers.delete(tabId);
  picker.port.disconnect();
  await sleep(80);
}

export function listenForComments() {
  chrome.runtime.onConnect.addListener((port) => {
    const tabId = port.sender && port.sender.tab && port.sender.tab.id;
    if (port.name !== 'comments' || tabId === undefined) return;
    const picker = { port, writing: false };
    pickers.set(tabId, picker);
    port.onMessage.addListener(({ writing }) => { picker.writing = Boolean(writing); });
    port.onDisconnect.addListener(() => { if (pickers.get(tabId) === picker) pickers.delete(tabId); });
  });
  chrome.action.onClicked.addListener(async (tab) => {
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/comments/picker.js'] }); }
    catch {
      // Chrome's own pages and the store let no extension in. The button itself says so.
      await quietly(() => chrome.action.setTitle({ tabId: tab.id, title: 'DSH Browser Bridge: Chrome does not allow comments on this page' }));
      await quietly(() => chrome.action.setBadgeText({ tabId: tab.id, text: '–' }));
    }
  });
  chrome.runtime.onMessage.addListener((message, sender, answer) => {
    if (sender.id !== chrome.runtime.id || !sender.tab || !message || !message.comment) return undefined;
    const { note, target = {}, tag, idAttr, classes, selector, text, rect } = message.comment;
    const comment = {
      id: crypto.randomUUID(), at: Date.now(), tabId: sender.tab.id, url: clip(sender.tab.url, 500), title: clip(sender.tab.title, 200),
      note: clip(note, 4000), target: { role: clip(target.role, 40), name: clip(target.name, 200), ...(target.row ? { row: clip(target.row, 200) } : {}) },
      tag: clip(tag, 40), idAttr: clip(idAttr, 80), classes: clip(classes, 160), selector: clip(selector, 400), text: clip(text, 300),
      rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
    };
    change((list) => [...list, comment].slice(-KEPT)).then(() => answer({ ok: true }), () => answer({ ok: false }));
    return true; // the answer comes later
  });
}

export const waitingComments = async () => (await read()).length;

// Gives what waits. A comment goes only when DSH says that it has it.
export const commentCommands = {
  async comments({ args = {} }) {
    const done = new Set(args.done || []);
    return { comments: done.size ? await change((list) => list.filter((one) => !done.has(one.id))) : await read() };
  },
};
