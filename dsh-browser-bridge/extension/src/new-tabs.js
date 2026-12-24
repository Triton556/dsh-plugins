// Tabs that a page opens by itself (target=_blank, window.open), and the user's
// place in the window.
//
// webNavigation names the real source tab; `openerTabId` is wrong for a link in a
// background tab. Chrome brings a new tab, and a tab with a dialog, to the front.
// The tab the user was looking at then gets its place back.

import * as owners from './owners.js';
import { quietly, sleep } from './util.js';

const active = new Map();  // windowId -> { now, before, at }
const opened = new Map();  // source tabId -> [tabId]
const acting = new Map();  // tabId -> until when what happens there is the agent's doing
const AFTER_ACTION_MS = 6000; // a click lets a page open tabs, copy and so on for five seconds
let windows = [];          // the focused window and the one before it

export function actionStarts(tabId) { acting.set(tabId, Infinity); }
export function actionEnds(tabId) { acting.set(tabId, Date.now() + AFTER_ACTION_MS); }
// Whether a new tab, a file or a copied text comes from a step of the agent. The user may
// work in a tab they lent, and what they do there stays theirs.
export const agentActs = (tabId) => (acting.get(tabId) || 0) > Date.now();

export function takeOpened(tabId) {
  const list = opened.get(tabId) || [];
  opened.delete(tabId);
  return list;
}

export function listenForNewTabs() {
  chrome.windows.onFocusChanged.addListener((id) => { windows = [id, windows[0]]; });
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    const known = active.get(windowId);
    active.set(windowId, { now: tabId, before: known ? known.now : null, at: Date.now() });
  });
  quietly(async () => {
    for (const tab of await chrome.tabs.query({ active: true })) if (!active.has(tab.windowId)) active.set(tab.windowId, { now: tab.id, before: null, at: 0 });
  });

  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => quietly(async () => {
    await owners.ready();
    const source = owners.record(sourceTabId);
    if (!source || !source.owner) return;
    // The user clicked a link in a tab they lent: that tab is theirs.
    if (!agentActs(sourceTabId)) return;
    opened.set(sourceTabId, [...(opened.get(sourceTabId) || []), tabId]);
    const watched = await watchedInstead(sourceTabId, tabId);
    await owners.take(tabId, { id: source.owner }, 'agent');
    await giveBack(watched, tabId);
    await putBehind(sourceTabId, tabId);
  }));
}

// The tab the user was watching before `intruder` came to the front; null when
// they were watching the agent's tab, since following it is fine then.
async function watchedInstead(agentTabId, intruder) {
  const { windowId } = await chrome.tabs.get(agentTabId);
  const seen = active.get(windowId);
  const watched = seen && (seen.now === intruder ? seen.before : seen.now);
  return watched && watched !== agentTabId ? { tabId: watched, windowId } : null;
}

// A pop-up window comes with the keyboard focus, and the user may be typing.
async function putBehind(agentTabId, intruder) {
  const [from, to] = await Promise.all([chrome.tabs.get(agentTabId), chrome.tabs.get(intruder)]);
  if (from.windowId === to.windowId) return;
  await sleep(50);
  const before = windows[0] === to.windowId ? windows[1] : windows[0];
  await quietly(() => chrome.windows.update(to.windowId, { focused: false }));
  if (before && before !== to.windowId && before !== chrome.windows.WINDOW_ID_NONE) await quietly(() => chrome.windows.update(before, { focused: true }));
}

async function giveBack(watched, intruder) {
  for (let i = 0; watched && i < 6; i += 1) {
    const tab = await chrome.tabs.get(intruder);
    if (tab.windowId !== watched.windowId) return;
    if (tab.active) { await chrome.tabs.update(watched.tabId, { active: true }); return; }
    await sleep(50);
  }
}

// A dialog in the agent's background tab must not pull the user over there.
export function keepUserPlace(tabId) {
  const known = [...active.values()].find((item) => item.now === tabId);
  return quietly(async () => {
    const { windowId } = await chrome.tabs.get(tabId);
    const seen = active.get(windowId);
    // Already in front for a while: the user is watching this tab.
    if (!seen || (known && Date.now() - known.at > 300)) return;
    const watched = seen.now === tabId ? seen.before : seen.now;
    if (watched) await giveBack({ tabId: watched, windowId }, tabId);
  });
}
