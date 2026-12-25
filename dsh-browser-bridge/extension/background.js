// DSH Browser Bridge: service worker entry. See ../DESIGN.md for the whole path.

import { abilitySession } from './src/abilities/index.js';
import { freeClipboard, holdClipboard, listenForCopies, watchFrames } from './src/clipboard.js';
import { listenForComments } from './src/comments/index.js';
import { configureDebugger, letGo, listenToChrome } from './src/debugger.js';
import { tabMoved } from './src/commands.js';
import { connect, keepAlive } from './src/host-link.js';
import { keepUserPlace, listenForNewTabs } from './src/new-tabs.js';
import * as owners from './src/owners.js';
import { moveRequests } from './src/requests.js';
import { forgetSnapshots } from './src/snapshot.js';
import { forgetTargets } from './src/targets.js';

const ALARM = 'dsh-bridge-keepalive';
// Chrome may stop this worker at any time, and only an event starts it again. The alarm is the one
// that comes for certain: with one a minute the bridge was silent for 58 s in a test. An extension
// that was loaded as a folder may have it this often; Chrome would give a packed one 30 s.
const WAKE_MS = 1000;
const CARE_MS = 30000; // how often there is more to do than being awake

configureDebugger({
  // A tab that was claimed again in the meantime is not the stopped agent's any more.
  onStoppedByUser: async () => { await owners.ready(); await Promise.all((await owners.stopByUser()).map((tabId) => (owners.ownerOf(tabId) ? undefined : letGo(tabId)))); },
  onDialog: keepUserPlace,
  onSessionStart: (tab) => { abilitySession(tab); watchFrames(tab); },
  onSessionEnd: freeClipboard,
  beforeFocus: holdClipboard,
});
listenToChrome();
listenForNewTabs();
listenForComments();
listenForCopies();

chrome.tabs.onRemoved.addListener((tabId) => {
  forgetSnapshots(tabId);
  forgetTargets(tabId);
  owners.ready().then(() => owners.forgetTab(tabId));
});
chrome.tabs.onReplaced.addListener((to, from) => { tabMoved(from, to); moveRequests(from, to); owners.ready().then(() => owners.moveTab(from, to)); });
// Chrome drops the badge when a page loads.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'complete' && owners.ownerOf(tabId)) owners.mark(tabId);
});

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(async () => {
  // A pressed Reload arrives here too; the installer waits for it after an update.
  await chrome.storage.local.set({ loadedAt: Date.now() });
  connect();
});
let caredAt = 0;
chrome.alarms.create(ALARM, { periodInMinutes: WAKE_MS / 60000 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM || Date.now() - caredAt < CARE_MS) return;
  caredAt = Date.now();
  keepAlive();
  await owners.ready();
  for (const tabId of await owners.releaseIdle()) await letGo(tabId);
});

connect();
