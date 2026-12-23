// Which kind of request brought each page: Chrome asks a person before it sends a
// form a second time, but not a program that reloads the page. The debugger session
// ends after a minute without calls and the worker may restart, so this outlives both.

import { quietly } from './util.js';

const KEY = 'requests';
const KEEP = 10; // documents per tab; going back can bring an earlier one again
let known = {};  // tabId -> [[loaderId, method]], the newest last

const loaded = quietly(async () => { known = { ...(await chrome.storage.session.get(KEY))[KEY], ...known }; });

export async function noteRequest(tabId, loaderId, method) {
  await loaded;
  known[tabId] = [...(known[tabId] || []).filter(([id]) => id !== loaderId), [loaderId, method]].slice(-KEEP);
  await quietly(() => chrome.storage.session.set({ [KEY]: known }));
}

// Without a loaderId: the last one this tab is known to have shown.
export async function methodOf(tabId, loaderId) {
  await loaded;
  const list = known[tabId] || [];
  const hit = loaderId ? list.find(([id]) => id === loaderId) : list.at(-1);
  return hit ? hit[1] : null;
}

// Chrome gives an unloaded tab a new number.
export async function moveRequests(from, to) {
  await loaded;
  if (!known[from]) return;
  known[to] = known[from];
  delete known[from];
  await quietly(() => chrome.storage.session.set({ [KEY]: known }));
}

export async function forgetRequests(tabId) {
  await loaded;
  if (!known[tabId]) return;
  delete known[tabId];
  await quietly(() => chrome.storage.session.set({ [KEY]: known }));
}
