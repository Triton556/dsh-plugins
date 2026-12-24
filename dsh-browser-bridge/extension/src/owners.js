// Which agent controls which tab, and how that is shown in Chrome.
//
// A tab has at most one controlling agent. Agents name only the tab; the broker
// in DSH adds who is calling. The state lives in chrome.storage.session because
// Chrome may restart the service worker at any time.

import { BridgeError } from './errors.js';
import { clip, quietly } from './util.js';
import { stoppedError } from './debugger.js';

export const IDLE_RELEASE_MS = 10 * 60000;
const KEY = 'ownership';
const COLORS = ['blue', 'green', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red'];
const BADGE = { blue: '#1a73e8', green: '#188038', purple: '#9334e6', orange: '#e8710a', cyan: '#007b83', pink: '#d01884', yellow: '#b06000', red: '#d93025' };

// agents: id -> { n, name, groups: { windowId: groupId }, stopped }
// tabs: tabId -> { owner, last, openedBy: 'agent' | 'user', at }
let state = { agents: {}, tabs: {} };
let loaded = null;

export function ready() {
  if (!loaded) {
    loaded = (async () => {
      const stored = await quietly(() => chrome.storage.session.get(KEY));
      if (stored && stored[KEY]) state = stored[KEY];
      const open = new Set((await chrome.tabs.query({})).map((tab) => String(tab.id)));
      for (const id of Object.keys(state.tabs)) if (!open.has(id)) delete state.tabs[id];
    })();
  }
  return loaded;
}

function save() {
  return quietly(() => chrome.storage.session.set({ [KEY]: state }));
}

export const record = (tabId) => state.tabs[tabId] || null;
export const ownerOf = (tabId) => (state.tabs[tabId] && state.tabs[tabId].owner) || null;
export const openedByAgent = (tabId, owner) => {
  const tab = state.tabs[tabId];
  return Boolean(tab && tab.openedBy === 'agent' && (tab.owner || tab.last) === owner.id);
};

export function label(agentId) {
  const agent = state.agents[agentId];
  return agent ? `A${agent.n} ${agent.name}`.trim() : 'another agent';
}

function agentFor(owner) {
  const known = state.agents[owner.id];
  if (known) {
    if (owner.name) known.name = clip(owner.name, 30);
    return known;
  }
  const used = new Set(Object.values(state.agents).map((agent) => agent.n));
  let n = 1;
  while (used.has(n)) n += 1;
  state.agents[owner.id] = { n, name: clip(owner.name || 'agent', 30), groups: {} };
  return state.agents[owner.id];
}

const colorOf = (agent) => COLORS[(agent.n - 1) % COLORS.length];

export async function take(tabId, owner, openedBy) {
  const tab = state.tabs[tabId];
  if (tab && tab.owner && tab.owner !== owner.id) throw ownedError(tabId);
  delete agentFor(owner).stopped;
  state.tabs[tabId] = { owner: owner.id, last: owner.id, openedBy: openedBy || (tab && tab.openedBy) || 'user', at: Date.now() };
  save();
  await mark(tabId);
}

function ownedError(tabId) {
  return new BridgeError('TAB_OWNED', `tab ${tabId} is controlled by ${label(ownerOf(tabId))}`, {
    next: 'Reading it is fine. To act, open your own tab with browser_open or ask that agent to release it.',
  });
}

// Input and navigation need control. An agent whose tab was only released for
// idling gets it back without a separate call, as long as nobody else took it.
export async function requireControl(tabId, owner) {
  assertNotStopped(owner);
  const tab = state.tabs[tabId];
  if (tab && tab.owner === owner.id) { tab.at = Date.now(); return; }
  if (tab && tab.owner) throw ownedError(tabId);
  if (tab && tab.last === owner.id) return take(tabId, owner);
  throw new BridgeError('NOT_CLAIMED', `tab ${tabId} is the user's own tab and you have not claimed it`, {
    next: `Call browser_claim {"tabId": ${tabId}} first, or work in your own tab from browser_open.`,
  });
}

export function touch(tabId, owner) {
  const tab = state.tabs[tabId];
  if (tab && tab.owner === owner.id) tab.at = Date.now();
}

export async function release(tabId, owner) {
  const tab = state.tabs[tabId];
  if (!tab || !tab.owner) return false;
  if (tab.owner !== owner.id) throw ownedError(tabId);
  // An explicit release is final: the next action needs a claim again.
  delete state.tabs[tabId];
  await quietly(() => chrome.tabs.ungroup(tabId));
  forgetIdleAgents();
  save();
  await mark(tabId);
  return true;
}

// Chrome gives an unloaded tab a new number.
export function moveTab(from, to) {
  if (!state.tabs[from]) return;
  state.tabs[to] = state.tabs[from];
  delete state.tabs[from];
  save();
  mark(to);
}

export function forgetTab(tabId) {
  if (!state.tabs[tabId]) return;
  delete state.tabs[tabId];
  forgetIdleAgents();
  save();
}

// The agent finished. Its tabs stay open so the user can look at the result; its
// group turns grey and folds, so one click closes everything it opened.
export async function endAgent(agentId) {
  const agent = state.agents[agentId];
  if (!agent) return [];
  const freed = [];
  for (const [id, tab] of Object.entries(state.tabs)) {
    if (tab.owner !== agentId && tab.last !== agentId) continue;
    if (tab.owner === agentId) freed.push(Number(id));
    delete state.tabs[id];
  }
  for (const groupId of Object.values(agent.groups)) {
    await quietly(async () => {
      const tabs = await chrome.tabs.query({ groupId });
      await chrome.tabGroups.update(groupId, { title: `✓ ${agent.name}`, color: 'grey', collapsed: !tabs.some((tab) => tab.active) });
    });
  }
  delete state.agents[agentId];
  save();
  await Promise.all(freed.map(mark));
  return freed;
}

// The user pressed Cancel on Chrome's debugging bar: a stop signal for every agent
// that holds a tab, not only for the tab whose session ended. They have to ask
// before they go on; browser_claim is their way back.
export async function stopByUser() {
  const freed = [];
  for (const [id, tab] of Object.entries(state.tabs)) {
    if (!tab.owner) continue;
    if (state.agents[tab.owner]) state.agents[tab.owner].stopped = true;
    tab.owner = null;
    freed.push(Number(id));
  }
  save();
  await Promise.all(freed.map(mark));
  return freed;
}

export function assertNotStopped(owner) {
  if (state.agents[owner.id] && state.agents[owner.id].stopped) throw stoppedError();
}

export async function releaseIdle(now = Date.now()) {
  const freed = [];
  for (const [id, tab] of Object.entries(state.tabs)) {
    if (!tab.owner || now - tab.at < IDLE_RELEASE_MS) continue;
    tab.owner = null;
    freed.push(Number(id));
  }
  if (freed.length) { save(); await Promise.all(freed.map(mark)); }
  return freed;
}

// A stop outlives the tabs: closing them is part of how a user stops an agent.
function forgetIdleAgents() {
  const used = new Set(Object.values(state.tabs).flatMap((tab) => [tab.owner, tab.last]));
  for (const id of Object.keys(state.agents)) if (!used.has(id) && !state.agents[id].stopped) delete state.agents[id];
}

export function overview() {
  return Object.entries(state.tabs)
    .filter(([, tab]) => tab.owner)
    .map(([id, tab]) => ({ tabId: Number(id), agent: label(tab.owner), owner: tab.owner }));
}

// A badge on every controlled tab, and a named coloured group for the tabs the
// agent opened. A tab the user lent stays where the user put it.
export async function mark(tabId) {
  const tab = state.tabs[tabId];
  const agent = tab && tab.owner ? state.agents[tab.owner] : null;
  const action = chrome.action;
  await quietly(() => action.setBadgeText({ tabId, text: agent ? `A${agent.n}` : '' }));
  await quietly(() => action.setTitle({ tabId, title: agent ? `DSH: ${label(tab.owner)} controls this tab` : 'DSH Browser Bridge' }));
  if (!agent) return;
  await quietly(() => action.setBadgeBackgroundColor({ tabId, color: BADGE[colorOf(agent)] }));
  if (tab.openedBy === 'agent') await quietly(() => group(tabId, agent));
}

async function group(tabId, agent) {
  const { windowId, groupId } = await chrome.tabs.get(tabId);
  const known = agent.groups[windowId];
  if (known !== undefined && groupId === known) return;
  if (known !== undefined && await quietly(() => chrome.tabs.group({ tabIds: [tabId], groupId: known })) !== undefined) return;
  const created = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
  agent.groups[windowId] = created;
  await chrome.tabGroups.update(created, { title: `A${agent.n} · ${agent.name}`, color: colorOf(agent), collapsed: false });
  save();
}
