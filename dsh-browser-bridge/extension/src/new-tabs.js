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

export function takeOpened(tabId) {
  const list = opened.get(tabId) || [];
  opened.delete(tabId);
  return list;
}

export function listenForNewTabs() {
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
    opened.set(sourceTabId, [...(opened.get(sourceTabId) || []), tabId]);
    const watched = await watchedInstead(sourceTabId, tabId);
    await owners.take(tabId, { id: source.owner }, 'agent');
    await giveBack(watched, tabId);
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
