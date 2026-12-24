// DSH Browser Bridge: service worker entry. See ../DESIGN.md for the whole path.

import { abilitySession } from './src/abilities/index.js';
import { listenForComments } from './src/comments/index.js';
import { configureDebugger, detach, listenToChrome } from './src/debugger.js';
import { tabMoved } from './src/commands.js';
import { connect, keepAlive } from './src/host-link.js';
import { keepUserPlace, listenForNewTabs } from './src/new-tabs.js';
import * as owners from './src/owners.js';
import { moveRequests } from './src/requests.js';
import { forgetSnapshots } from './src/snapshot.js';
import { forgetTargets } from './src/targets.js';

const ALARM = 'dsh-bridge-keepalive';

configureDebugger({
  onStoppedByUser: () => { owners.ready().then(() => owners.stopByUser()); },
  onDialog: keepUserPlace,
  onSessionStart: abilitySession,
});
listenToChrome();
listenForNewTabs();
listenForComments();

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
chrome.alarms.create(ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM) return;
  keepAlive();
  await owners.ready();
  for (const tabId of await owners.releaseIdle()) await detach(tabId);
});

connect();
