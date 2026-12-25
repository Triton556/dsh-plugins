// Comments of the user on a page: the button of the extension, a click on a place, a few
// words. They wait here until DSH shows them beside the message box (plugin/client.js).
//
// No debugger and no agent takes part, so Chrome shows no bar, and the picker works on
// every ordinary page. The user points at one thing and says something about it; that is
// their own act, so it also works on sites that are closed to agents. Their words about that one
// thing leave the page, and a picture of it. What stands in fields does not, except in the
// picture of a field they pointed at. Of a closed site DSH gets no picture.

import { send } from '../debugger.js';
import { BridgeError } from '../errors.js';
import { frameProblem } from '../policy.js';
import { quietly, sleep } from '../util.js';
import { cut, take } from './picture.js';

// A picker answers at once, but not on a busy computer or in a page that hangs.
const LEAVE_MS = 3000;
const HIDE_MS = 3000;

// The user was told that a comment waits, so it outlives Chrome, a reload and an update.
const read = async () => (await chrome.storage.local.get('comments')).comments || [];
// One after the other: two quick comments must not write over each other.
let last = Promise.resolve();
const change = (fn, more = {}) => {
  const next = last.then(async () => { const comments = fn(await read()); await chrome.storage.local.set({ comments, ...more }); return comments; });
  last = next.catch(() => {}); // one that could not be written does not hold up the others
  return next;
};

// The pictures lie beside the list: it is read every few seconds, they only once.
const pictureKey = (id) => `picture:${id}`;
const isPicture = (value) => typeof value === 'string' && value.startsWith('data:image/jpeg;base64,');
async function withPictures(comments, policy) {
  const kept = comments.some((one) => one.pictured) ? await chrome.storage.local.get(comments.map((one) => pictureKey(one.id))) : {};
  return comments.map(({ pictured, frames, ...comment }) => {
    const picture = kept[pictureKey(comment.id)];
    return picture && ![comment.url, ...(frames || [])].some((url) => frameProblem(url, policy)) ? { ...comment, picture } : comment;
  });
}

const clip = (value, size) => String(value ?? '').slice(0, size);

// tabId -> { port, box, writing, gone, left, hidden }: pages where the picker is open
const pickers = new Map();
export const userWrites = () => [...pickers.values()].some((picker) => picker.writing);

// With two Chrome profiles DSH talks to one of them only. The host says whether it is this one.
let elsewhere = false;
export const hostServes = (serving) => { elsewhere = !serving; };

// The picker takes every click on its page, those of an agent too. So it goes when an agent
// acts there, unless the user is in the middle of a comment: that is not thrown away. The
// picker itself decides, because the first letter may be younger than what is known here.
export async function makeWay(tabId) {
  const picker = pickers.get(tabId);
  if (!picker) return;
  if (!picker.writing) {
    picker.port.postMessage({ leave: true });
    await Promise.race([picker.gone, sleep(LEAVE_MS)]);
  }
  if (pickers.get(tabId) === picker) throw new BridgeError('USER_COMMENTING', 'the user is writing a comment on this page', { next: 'Wait a moment and repeat the call, or work in another tab.' });
}

// What the extension draws is no part of the page. For a picture the box is made transparent
// and keeps the focus, so the user goes on writing.
export async function withoutBox(tabId, run) {
  const picker = pickers.get(tabId);
  if (!picker) return run();
  const hidden = new Promise((resolve) => { picker.hidden = resolve; });
  picker.port.postMessage({ hide: true });
  await Promise.race([hidden, sleep(HIDE_MS)]);
  try { return await run(); }
  finally { await quietly(() => picker.port.postMessage({ hide: false })); }
}

// The node of the box, for the outline: Chrome's tree also shows what is in closed shadow trees.
export async function boxNode(tab) {
  const picker = pickers.get(tab.tabId);
  if (!picker || !picker.box) return undefined;
  const { result } = await send(tab, 'Runtime.evaluate', { expression: `document.getElementById(${JSON.stringify(picker.box)})` });
  return result.objectId ? (await send(tab, 'DOM.describeNode', { objectId: result.objectId })).node.backendNodeId : undefined;
}

export function listenForComments() {
  chrome.runtime.onConnect.addListener((port) => {
    const tabId = port.sender && port.sender.tab && port.sender.tab.id;
    if (port.name !== 'comments' || tabId === undefined) return;
    const picker = { port, writing: false };
    picker.gone = new Promise((resolve) => { picker.left = resolve; });
    pickers.set(tabId, picker);
    port.onMessage.addListener(({ box, writing, hidden }) => {
      if (box) picker.box = box;
      if (writing !== undefined) picker.writing = writing;
      if (hidden && picker.hidden) picker.hidden();
    });
    port.onDisconnect.addListener(() => { if (pickers.get(tabId) === picker) pickers.delete(tabId); picker.left(); });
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
    if (sender.id !== chrome.runtime.id || !sender.tab || !message) return undefined;
    if (message.picture) { (message.picture === 'take' ? take(sender.tab.id) : cut(sender.tab.id, message.picture)).then(answer, () => answer(null)); return true; }
    if (!message.comment) return undefined;
    keep(message.comment, sender).then(() => answer({ ok: true, elsewhere }), () => answer({ ok: false }));
    return true; // the answer comes later
  });
}

// The address is the one of the page that sends: when it is being closed, the tab may show the
// next one already.
async function keep({ note, title, target = {}, tag, idAttr, classes, selector, text, rect, picture, frames }, { tab, url }) {
  const comment = {
    id: crypto.randomUUID(), at: Date.now(), tabId: tab.id, url: clip(url || tab.url, 500), title: clip(title, 200),
    note: clip(note, 4000), target: { role: clip(target.role, 40), name: clip(target.name, 200), ...(target.row ? { row: clip(target.row, 200) } : {}) },
    tag: clip(tag, 40), idAttr: clip(idAttr, 80), classes: clip(classes, 160), selector: clip(selector, 400), text: clip(text, 300),
    rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
  };
  if (isPicture(picture)) {
    // A frame that was chosen shows a site of its own, which may be closed to agents. What
    // counts is what stood in it when the picture was taken: some move on by themselves.
    const sites = /^(iframe|frame|object|embed)$/.test(tag) && Array.isArray(frames) ? frames.map((url) => clip(url, 500)) : [];
    // The disk may be too full for a picture and still take the words.
    try { return await change((list) => [...list, { ...comment, pictured: true, frames: sites }], { [pictureKey(comment.id)]: picture }); } catch { /* without it */ }
  }
  return change((list) => [...list, comment]);
}

export const waitingComments = async () => (await read()).length;

// Gives what waits. A comment goes only when DSH says that it has it.
export const commentCommands = {
  async comments({ args = {}, policy }) {
    const done = new Set(args.done || []);
    if (!done.size) return { comments: await withPictures(await read(), policy) };
    await change((list) => list.filter((one) => !done.has(one.id)));
    await chrome.storage.local.remove([...done].map(pictureKey));
    return { comments: [] };
  },
};
