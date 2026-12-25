// DSH Browser Bridge: service worker entry. See ../DESIGN.md for the whole path.

import { abilitySession } from './src/abilities/index.js';
import { listenToBackstage, openBackstage } from './src/backstage/index.js';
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
import { quietly } from './src/util.js';

const ALARM = 'dsh-bridge-keepalive';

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
listenToBackstage(keepAlive);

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
// Chrome's shortest time. It only matters when the hidden page (src/backstage) is gone as well.
chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM) return;
  keepAlive();
  quietly(openBackstage);
  await owners.ready();
  for (const tabId of await owners.releaseIdle()) await letGo(tabId);
});

connect();
