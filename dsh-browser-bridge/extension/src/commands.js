// What each request from DSH does. Requests to one tab run one after another in
// the order they arrived; different tabs run side by side.

import { abilitiesAgentEnded, abilityCommands } from './abilities/index.js';
import { begunSince } from './abilities/downloads.js';
import { forgetClipboard, holdClipboard, takeCopied } from './clipboard.js';
import { commentCommands, makeWay, userWrites, waitingComments, withoutBox } from './comments/index.js';
import { BridgeError } from './errors.js';
import * as owners from './owners.js';
import { current, emulateFocus, letGo, send, withSession } from './debugger.js';
import { cardsBefore, changesSince, forgetSnapshots, itemOf, resolveRef, takeSnapshot } from './snapshot.js';
import { caughtUp, settled } from './settle.js';
import { findFields, findTarget, forgetTargets, hasActed, look } from './targets.js';
import { assertFrameAllowed, callOnObject } from './frames.js';
import { listClosed } from './in-page.js';
import { clickTarget, hoverTarget, pressKeys, typeText } from './input.js';
import { fileFieldFor, fillField, theOnlyFileField, uploadFiles } from './fields.js';
import { alreadySo, assertReachable, checkWish, conditionMet, navigate, readPageText, screenshot, scroll, waitFor, waitLoaded, wouldResend } from './page.js';
import { actionEnds, actionStarts, takeOpened } from './new-tabs.js';
import { assertAllowed, shown } from './policy.js';
import { methodOf } from './requests.js';
import { clip, quietly, sleep } from './util.js';

export const PROTOCOL_VERSION = 3;
const SETTLE_MS = 120;
const SUGGESTIONS_MS = 1000;
const FOLLOW_NAVIGATION_MS = 10000;
const LISTEN_MS = 3000; // how long closing a tab waits for the debugger
const CLOSE_MS = 3000;

const queues = new Map(); // tabId -> promise of the last request
const jobs = new Map();   // request id -> job

class Job {
  constructor(id, deadlineMs) {
    this.id = id;
    this.deadline = Date.now() + Math.min(Math.max(Number(deadlineMs) || 15000, 500), 120000);
    this.cancelled = false;
  }

  // Called before the work starts and between its steps.
  check() {
    if (this.cancelled) throw new BridgeError('CANCELLED', 'the call was cancelled');
  }
}

export function cancel(id) {
  const job = jobs.get(id);
  if (job) job.cancelled = true;
}

export function cancelAll() {
  for (const job of jobs.values()) job.cancelled = true;
}

function inOrder(tabId, job, run) {
  const last = queues.get(tabId) || Promise.resolve();
  const next = last.then(async () => {
    job.check();
    // Nobody waits for this answer any more, so the page must stay untouched.
    if (Date.now() > job.deadline) throw new BridgeError('DEADLINE_EXCEEDED', 'the tab was busy with earlier calls until the time ran out; nothing was done', { next: 'Repeat the call.' });
    return run();
  });
  const settled = next.catch(() => {});
  queues.set(tabId, settled);
  settled.then(() => { if (queues.get(tabId) === settled) queues.delete(tabId); });
  return next;
}

// --- access --------------------------------------------------------------

async function tabInfo(tabId) {
  if (!Number.isInteger(tabId)) throw new BridgeError('TAB_REQUIRED', 'tabId is missing', { next: 'Take it from browser_tabs or browser_open.' });
  try { return await chrome.tabs.get(tabId); }
  catch { throw new BridgeError('TAB_CLOSED', `there is no tab ${tabId}`, { next: 'List tabs with browser_tabs or open a new one with browser_open.' }); }
}

const brief = (tab) => shown(tab, {});

function readTab(request, run) {
  const { tabId, job, owner, policy } = request;
  return inOrder(tabId, job, async () => {
    const info = await tabInfo(tabId);
    assertAllowed(info.url, policy);
    if (info.discarded) throw new BridgeError('TAB_UNLOADED', 'Chrome unloaded this tab to save memory', { next: 'Reload it with browser_navigate {"action":"reload"} after claiming it.' });
    owners.assertNotStopped(owner);
    owners.touch(tabId, owner);
    return withSession(tabId, (tab) => { tab.policy = policy; return run(tab, info); });
  });
}

// Runs one action and reports what became of it. After `sending()` the honest
// answers are "dispatched" and "uncertain", never "nothing happened".
function actOnTab(request, run, { reachable = true } = {}) {
  const { tabId, job, owner, policy } = request;
  const { expect } = request.args;
  return inOrder(tabId, job, async () => {
    const info = await tabInfo(tabId);
    if (reachable) assertAllowed(info.url, policy, true);
    await owners.requireControl(tabId, owner);
    if (isUnloaded(info) || (request.args.url && isChromePage(info.url))) { request.awake = await wakeUp(tabId, request); request.emptied = !request.awake; }
    actionStarts(tabId);
    return withSession(tabId, async (tab) => {
      tab.policy = policy;
      tab.leaving = false; // somebody works here again
      if (expect) await checkWish(tab, expect);
      // Scrolling looks for something; it does not bring it about.
      const before = expect && request.op !== 'scroll' && await alreadySo(tab, expect);
      const navigations = request.awake ? -1 : tab.navigations;
      const began = Date.now();
      await makeWay(tab.tabId);
      await holdFileDialogs(tab);
      if (request.op !== 'navigate') await holdClipboard(tab);
      let sent = false;
      let closed = false;
      // What a command already knows survives when a dialog or a closing tab cuts it short.
      const result = {};
      request.note = (facts) => Object.assign(result, facts);
      try { Object.assign(result, await run(tab, () => { job.check(); sent = true; request.sent = true; }, info)); }
      catch (error) {
        if (!sent || (error.data && error.data.settled)) throw error;
        if (error.code === 'TAB_CLOSED') closed = true;
        else if (error.code === 'VALUE_NOT_APPLIED' || (error.code !== 'DIALOG_OPEN' && error.data && error.data.applied === false)) throw error;
        else if (error.code !== 'DIALOG_OPEN') {
          throw new BridgeError('UNCERTAIN', `the input was sent, but the answer was lost (${error.message})`, { next: 'Read the tab before you repeat anything: the action may already have happened.' });
        }
      }
      const after = closed ? { closed: true } : await aftermath(tab, navigations, policy, expect ? undefined : began);
      const answer = { outcome: 'dispatched', tabId, ...result, after };
      if (!closed) await lookFor(tab, request.args.expect, job, answer, before);
      Object.assign(after, besides(tab, began));
      if (request.args.program) hasActed(tab, owner);
      if (!closed) answer.changes = await whatChanged(tab, owner, after, request.args.program);
      // Also tabs that came late, after the answer to the previous action.
      const newTabs = await openedTabs(tabId, policy);
      if (newTabs.length) after.newTabs = newTabs;
      return answer;
    }).catch(async (error) => {
      // The page was asked for already, so a failure from here on is no refusal.
      if (!request.awake || !['TAB_UNAVAILABLE', 'PAGE_NOT_RESPONDING', 'SESSION_LOST'].includes(error.code)) throw error;
      const now = await quietly(() => chrome.tabs.get(tabId));
      throw new BridgeError('UNCERTAIN', `the page was requested, but nothing to work with has come${now ? `; the tab shows ${shown(now, policy).url || 'a site the user closed to agents'}${now.status === 'loading' ? ' and is still loading' : ''}` : ''}`, { next: 'It may be a download or a slow server. Look with browser_tabs before you ask for it again.' });
    }).finally(() => { actionEnds(tabId); releaseFileDialogs(tabId, owner); });
  });
}

// What a step brought besides the page: a text that was copied, files that began. Asked for
// at the end, since a page may first ask its server.
function besides(tab, began) {
  const files = begunSince(tab, began);
  return { ...takeCopied(tab, began), ...(files.length ? { downloads: files } : {}) };
}

async function openedTabs(tabId, policy) {
  const tabs = await Promise.all(takeOpened(tabId).map((id) => quietly(() => chrome.tabs.get(id))));
  return tabs.filter(Boolean).map((tab) => shown(tab, policy));
}

const isUnloaded = (info) => info.discarded || info.status === 'unloaded';
const isChromePage = (url) => Boolean(url) && !/^(https?|about|data|blob):/i.test(url);

// Chrome unloaded the page, it crashed, or it is one of Chrome's own: the debugger
// cannot talk to it. For an address an empty page takes its place first, so that the
// address itself is asked for once and under observation. Returns true when Chrome has
// loaded the page again by itself, which is all that "reload" asks for.
async function wakeUp(tabId, { op, args, job, policy }) {
  if (op !== 'navigate') throw new BridgeError('TAB_UNLOADED', 'the page in this tab is not loaded', { next: 'Load it with browser_navigate {"action": "reload"}.' });
  const until = Math.min(job.deadline - 8000, Date.now() + 40000);
  if (args.url) {
    await chrome.tabs.update(tabId, { url: 'about:blank' });
    for (let info = {}; Date.now() < until && !(info.url === 'about:blank' && info.status === 'complete');) { await sleep(50); info = await chrome.tabs.get(tabId); }
    return false;
  }
  if (args.action !== 'reload') throw new BridgeError('TAB_UNLOADED', `the page in this tab is not loaded, so it is not known where "${args.action}" leads`, { next: 'Load it first with browser_navigate {"action": "reload"}, or pass the url you need.' });
  if (await methodOf(tabId) === 'POST') throw wouldResend((await chrome.tabs.get(tabId)).url, policy);
  await chrome.tabs.reload(tabId);
  while (Date.now() < until && (await chrome.tabs.get(tabId)).status !== 'complete') await sleep(100);
  return true;
}

// A file button would open the system dialog on the user's screen. In the agent's
// own tabs it is always held back, in a lent tab only around an action, so that the
// user's own buttons keep working.
const FILE_DIALOG_MS = 5000;

async function holdFileDialogs(tab) {
  clearTimeout(tab.releaseTimer);
  if (tab.intercepting) return;
  await send(tab, 'Page.setInterceptFileChooserDialog', { enabled: true });
  tab.intercepting = true;
}

function releaseFileDialogs(tabId, owner) {
  const tab = current(tabId);
  if (!tab || owners.openedByAgent(tabId, owner)) return;
  clearTimeout(tab.releaseTimer);
  tab.releaseTimer = setTimeout(async () => {
    if (tab.gone) return;
    // A field the page asked to fill is remembered and can be filled without this.
    if (tab.dialog) { releaseFileDialogs(tabId, owner); return; }
    tab.intercepting = false;
    await send(tab, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  }, FILE_DIALOG_MS);
}

// Looks for the result the agent named. The input is already in the page, so
// whatever goes wrong here is a note, never an error in place of the outcome.
async function lookFor(tab, expect, job, answer, before) {
  if (!expect || tab.dialog) return;
  try {
    // It was there before the action. Only going away and coming back proves something.
    if (before) {
      let changed = false;
      for (let i = 0; i < 10 && !changed; i += 1) { await sleep(100); changed = (await conditionMet(tab, expect, 1000)) === Boolean(expect.gone); }
      if (!changed) { answer.expectation = 'before'; return; }
    }
    const { met, elapsedMs } = await waitFor(tab, expect, job, expect.timeoutMs);
    answer.expectation = met ? 'met' : 'not_met';
    answer.waitedMs = elapsedMs;
    if (met) answer.outcome = 'confirmed';
  } catch (error) {
    if (error.code === 'TAB_CLOSED') { answer.after.closed = true; return; }
    if (error.code === 'SITE_BLOCKED') { Object.assign(answer.after, { warning: error.message, url: '', title: '', navigated: true }); return; }
    if (!tab.dialog) answer.expectation = 'unknown';
  }
  if (tab.dialog) answer.after.dialog = dialogOf(tab);
  const now = await quietly(() => chrome.tabs.get(tab.tabId));
  if (now) Object.assign(answer.after, { url: clip(now.url, 300), title: clip(now.title, 120) });
}

const dialogOf = (tab) => ({ type: tab.dialog.type, message: tab.dialog.message.slice(0, 500) });

// The page's news after an action. Reading them must never spoil the answer.
async function whatChanged(tab, owner, after, program) {
  if (tab.dialog || tab.gone || after.closed || after.warning || !/^https?:/i.test(after.url)) return undefined;
  try {
    assertAllowed((await chrome.tabs.get(tab.tabId)).url, tab.policy);
    return await changesSince(tab, owner, { newPage: Boolean(after.navigated), program }) || undefined;
  }
  catch { return undefined; }
}

// `since`: when the step began; without it nothing is waited for but the page itself.
async function aftermath(tab, navigations, policy, since) {
  await sleep(SETTLE_MS);
  if (!tab.loading && !tab.dialog && !tab.gone) await caughtUp(tab);
  const end = Date.now() + FOLLOW_NAVIGATION_MS;
  while (tab.loading && !tab.dialog && !tab.gone && Date.now() < end) await sleep(50);
  if (since !== undefined) await settled(tab, since, tab.navigations > navigations);
  const info = await quietly(() => chrome.tabs.get(tab.tabId));
  if (!info) return { closed: true };
  const after = { url: clip(info.pendingUrl || info.url, 300), title: clip(info.title, 120), navigated: tab.navigations > navigations };
  if (tab.loading) after.loading = true;
  if (tab.dialog) after.dialog = dialogOf(tab);
  if (tab.fileChooser) after.fileChooser = true;
  if (after.navigated && /^https?:/i.test(info.url)) {
    // Where a closed site begins, even its title stays closed.
    try { assertAllowed(info.url, policy); } catch (error) { Object.assign(after, { warning: error.message, url: '', title: '' }); }
  }
  return after;
}

const LOOKING = { looking: true };

const targetOf = async (tab, owner, ref, { row, filling } = {}) => {
  if (!ref) throw new BridgeError('INVALID_REF', 'ref is missing', { next: 'Take it from browser_ax.' });
  const target = await resolveRef(tab, owner, ref, { row, filling });
  assertFrameAllowed(tab, target.frame);
  return target;
};
const named = (target) => ({ ref: target.ref, role: target.role, name: target.name });

// A page may need a moment: the menu opens, the button becomes free. As long as nothing
// was sent, the step is tried again; what will not go away by itself is told at once.
const PATIENCE_MS = 5000;
const NEAR_MS = 700; // the row is there, only the button in it has another name
const MAY_COME = new Set(['NOT_FOUND', 'TARGET_DISABLED', 'TARGET_HIDDEN', 'PAGE_NOT_RESPONDING']);

// Runs a step on the element that the arguments mean: a reference, or a description that
// is looked up now. `step(find)` calls find() for the target, also once more right before
// it presses.
async function onTarget(request, tab, step) {
  const { args, owner, job } = request;
  if (!args.target) return step(() => targetOf(tab, owner, args.ref, args));
  const began = Date.now();
  for (;;) {
    try {
      const { ref, row } = await findTarget(tab, owner, args.target, args);
      return await step(() => targetOf(tab, owner, ref, { row }));
    } catch (error) {
      const moved = error.code === 'STALE_REF' && args.target.row !== undefined;
      const patience = error.data && error.data.near && error.data.near.length ? NEAR_MS : PATIENCE_MS;
      if (request.sent || !(moved || MAY_COME.has(error.code)) || Date.now() - began > patience) throw error;
      job.check();
      await sleep(150);
    }
  }
}

// The element that a picture or a scroll is about, by reference or by words, or null.
async function toLookAt({ args, owner }, tab) {
  if (args.ref) return resolveRef(tab, owner, args.ref, LOOKING);
  if (!args.target) return null;
  const { ref } = await findTarget(tab, owner, args.target, args, { looking: true });
  return resolveRef(tab, owner, ref, LOOKING);
}

// --- commands ------------------------------------------------------------

// Every Chrome profile has its own sign-ins, so DSH has to notice when another one
// answers.
async function profileId(profile) {
  if (profile) return profile;
  const made = crypto.randomUUID();
  await chrome.storage.local.set({ profile: made });
  return made;
}

export const commands = {
  async hello() {
    const { version } = chrome.runtime.getManifest();
    const { profile, loadedAt = 0 } = await chrome.storage.local.get(['profile', 'loadedAt']);
    return { protocol: PROTOCOL_VERSION, version, profile: await profileId(profile), loadedAt };
  },

  async status({ policy } = {}) {
    const held = await Promise.all(owners.overview().map(async (item) => {
      const tab = await quietly(() => chrome.tabs.get(item.tabId));
      return { ...item, ...(tab ? shown(tab, policy) : {}), attached: Boolean(current(item.tabId)) };
    }));
    return { version: chrome.runtime.getManifest().version, protocol: PROTOCOL_VERSION, tabs: held };
  },

  // For the line in DSH and for the installer; no agent is behind it.
  overview: async ({ policy } = {}) => ({ ...await commands.status({ policy }), comments: await waitingComments(), userWrites: userWrites() }),

  async tabs({ args, owner, policy }) {
    const match = String(args.match || '').trim().toLowerCase();
    const all = await chrome.tabs.query({});
    const tabs = [];
    let hidden = 0;
    for (const tab of all) {
      if (match && !`${tab.title} ${tab.pendingUrl || ''} ${tab.url}`.toLowerCase().includes(match)) continue;
      try { assertAllowed(tab.pendingUrl || tab.url, policy); }
      catch (error) { if (error.code === 'SITE_BLOCKED') hidden += 1; continue; }
      const holder = owners.ownerOf(tab.id);
      tabs.push({ ...brief(tab), active: tab.active, ...(holder ? { control: holder === owner.id ? 'you' : owners.label(holder) } : {}), ...(tab.discarded ? { unloaded: true } : {}) });
    }
    return { tabs, ...(hidden ? { hidden } : {}) };
  },

  async open({ args, owner, policy, job }) {
    assertAllowed(args.url, policy);
    if (args.resume !== true) owners.assertNotStopped(owner);
    const window = await quietly(() => chrome.windows.getLastFocused({ windowTypes: ['normal'] }));
    const tab = window
      ? await chrome.tabs.create({ url: args.url, active: false, windowId: window.id })
      : (await chrome.windows.create({ url: args.url, focused: false })).tabs[0];
    await owners.take(tab.id, { ...owner, name: args.label || owner.name }, 'agent');
    return inOrder(tab.id, job, () => withSession(tab.id, async (session) => {
      session.policy = policy;
      try {
        await holdFileDialogs(session);
        await emulateFocus(session);
        const loaded = await waitLoaded(session, job);
        await assertReachable(session);
        const info = await tabInfo(tab.id);
        // The server has not answered yet, so there is no page to look at.
        if (!/^https?:/i.test(info.url) && info.pendingUrl) { assertAllowed(info.pendingUrl, policy); return { ...brief(info), loaded: false }; }
        assertAllowed(info.url, policy); // the address may have led somewhere else
        // Many pages draw their content a moment after they are loaded.
        let changes = await changesSince(session, owner, { newPage: true });
        for (let i = 0; !changes.page.total && i < 8; i += 1) { await sleep(200); changes = await changesSince(session, owner, { newPage: true }); }
        if (await settled(session, 0, true)) changes = await changesSince(session, owner, { newPage: true });
        if (args.program) await look(session, owner, args);
        return { ...brief(await tabInfo(tab.id)), loaded, changes };
      } catch (error) {
        if (error.code === 'DIALOG_OPEN') return { ...brief(await tabInfo(tab.id)), loaded: false, after: { dialog: dialogOf(session) } };
        // A tab that shows nothing useful is only in the user's way.
        if (['NAVIGATION_FAILED', 'SITE_BLOCKED', 'PAGE_NOT_SUPPORTED'].includes(error.code)) { await quietly(() => chrome.tabs.remove(tab.id)); throw error; }
        throw new BridgeError(error.code || 'INTERNAL', `${error.message} (tab ${tab.id} is open and yours)`, { next: error.next, data: error.data });
      }
    }));
  },

  async claim({ tabId, owner, policy }) {
    const info = await tabInfo(tabId);
    assertAllowed(info.url, policy);
    await owners.take(tabId, owner);
    return { ...brief(info), active: info.active };
  },

  async release({ tabId, owner }) {
    await tabInfo(tabId);
    const released = await owners.release(tabId, owner);
    if (released) await letGo(tabId);
    return { tabId, released };
  },

  async close({ tabId, owner, job }) {
    await tabInfo(tabId);
    await owners.requireControl(tabId, owner);
    if (!owners.openedByAgent(tabId, owner)) throw new BridgeError('NOT_YOUR_TAB', 'the user opened this tab, so it stays open', { next: 'Give it back with browser_release.' });
    return inOrder(tabId, job, async () => {
      // A page with unsaved input asks first, and only the debugger sees the question.
      // Chrome's own pages and crashed ones do not let it in; they ask nothing either.
      let finish;
      const finished = new Promise((resolve) => { finish = resolve; });
      const listening = isUnloaded(await tabInfo(tabId)) ? null : new Promise((resolve) => { withSession(tabId, () => { resolve(); return finished; }).catch(resolve); });
      await Promise.race([listening, sleep(LISTEN_MS)]);
      try {
        const removed = chrome.tabs.remove(tabId).then(() => true, () => true);
        for (const until = Date.now() + CLOSE_MS; Date.now() < until;) {
          if (await Promise.race([removed, sleep(50)])) return { tabId, closed: true };
          const session = current(tabId);
          if (session && session.dialog) return { tabId, closed: false, after: { dialog: dialogOf(session) } };
        }
        return { tabId, closed: !(await quietly(() => chrome.tabs.get(tabId))) };
      } finally { finish(); }
    });
  },

  ax: (request) => readTab(request, async (tab, info) => ({ ...brief(info), ...(await takeSnapshot(tab, request.owner, request.args)) })),

  // The whole page as data, for programs.
  look: (request) => readTab(request, async (tab, info) => {
    const { entries, skipped } = await look(tab, request.owner, request.args);
    return { ...brief(info), items: entries.map(itemOf), ...(skipped.length ? { unreadFrames: skipped } : {}) };
  }),

  text: (request) => readTab(request, async (tab, info) => {
    const target = request.args.ref ? await resolveRef(tab, request.owner, request.args.ref, LOOKING) : null;
    // A program that reads the text has seen the page.
    if (request.args.program) await look(tab, request.owner, request.args);
    return { ...brief(info), ...(await readPageText(tab, target, request.args)) };
  }),

  shot: (request) => readTab(request, async (tab, info) => {
    const target = await toLookAt(request, tab);
    return { ...brief(info), ...(await withoutBox(tab.tabId, () => screenshot(tab, target, request.args, owners.ownerOf(request.tabId) === request.owner.id))) };
  }),

  // Waiting only looks at the page, so it must not hold up the agent that works in it.
  async wait({ tabId, args, job, owner, policy }) {
    const info = await tabInfo(tabId);
    assertAllowed(info.pendingUrl || info.url, policy);
    owners.assertNotStopped(owner);
    owners.touch(tabId, owner);
    return withSession(tabId, async (tab) => {
      tab.policy = policy;
      await checkWish(tab, args);
      const result = await waitFor(tab, args, job, args.timeoutMs);
      const now = await tabInfo(tabId);
      assertAllowed(now.url, policy);
      return { ...brief(now), ...result };
    });
  },

  scroll: (request) => actOnTab(request, async (tab) => {
    await emulateFocus(tab);
    const target = await toLookAt(request, tab);
    const result = await scroll(tab, target, request.args, request.job);
    // Looking for something and reaching the end without it is an answer already.
    if (result.stopped === 'end') request.args = { ...request.args, expect: request.args.expect && { ...request.args.expect, timeoutMs: 300 } };
    return { scroll: result };
  }),

  click: (request) => actOnTab(request, async (tab, sending) => {
    const { args } = request;
    return onTarget(request, tab, async (find) => {
      const target = await find();
      request.note({ target: named(target) });
      tab.fileChooser = null;
      await clickTarget(tab, target, { button: args.button, count: args.double ? 2 : 1, modifiers: args.modifiers }, sending, find);
      return { target: named(target) };
    });
  }),

  hover: (request) => actOnTab(request, (tab, sending) => onTarget(request, tab, async (find) => {
    const target = await find();
    await hoverTarget(tab, target, sending);
    return { target: named(target) };
  })),

  fill: (request) => actOnTab(request, async (tab, sending) => {
    const fields = Array.isArray(request.args.fields) ? request.args.fields : [];
    if (!fields.length) throw new BridgeError('INVALID_ARGUMENT', 'fields is empty', { next: 'Pass fields: [{"ref": "s3e2", "value": "text"}].' });
    // Fields named by their label get their references first, all of them or none.
    if (fields.some((field) => field.ref === undefined)) { const refs = await findFields(tab, request.owner, fields, request.args); fields.forEach((field, i) => { field.ref = refs[i]; delete field.row; }); }
    // All of them first, so that a wrong reference leaves the whole form untouched.
    const targets = [];
    if (fields.length > 1) for (const field of fields) targets.push(await targetOf(tab, request.owner, field.ref, { row: field.row }));
    const filling = targets.some((target) => target.entry.inRow) ? await cardsBefore(tab, targets) : null;
    const filled = [];
    request.note({ filled, asked: fields.length });
    for (const field of fields) {
      try {
        const target = await targetOf(tab, request.owner, field.ref, { row: field.row, filling });
        if (target.entry.inRow) filling?.touched.add(target.entry.inRow.node);
        const entry = named(target);
        const done = await fillField(tab, target, field, () => { sending(); request.note({ working: entry }); }, () => targetOf(tab, request.owner, field.ref, { row: field.row, filling }));
        filled.push({ ...entry, ...done });
        request.note({ working: undefined });
      } catch (error) {
        if (!filled.length || !(error instanceof BridgeError) || error.code === 'DIALOG_OPEN') throw error;
        // Say what is done already, so the agent continues instead of starting over.
        throw new BridgeError(error.code, `${error.message}. Already filled: ${filled.map((item) => item.ref).join(', ')}`, { next: error.next, data: { ...error.data, applied: false } });
      }
    }
    return { filled };
  }),

  type: (request) => actOnTab(request, async (tab, sending) => {
    const { args, owner } = request;
    if (typeof args.text !== 'string' || !args.text) throw new BridgeError('INVALID_ARGUMENT', 'text is empty', { next: 'To clear a field use browser_fill with an empty value.' });
    const target = args.target ? await onTarget(request, tab, (find) => find()) : args.ref ? await targetOf(tab, owner, args.ref, args) : null;
    request.note({ typed: 0, asked: args.text.length, ...(target ? { target: named(target) } : {}), ...(args.submit ? { submitted: false } : {}) });
    await typeText(tab, args.text, target, sending, (typed) => request.note({ typed }));
    request.note({ typed: args.text.length });
    if (args.submit) { request.note({ submitted: true }); await pressKeys(tab, 'ENTER', () => {}); }
    // Suggestions come a moment after the last letter; whoever looks before sees none.
    else if (target && !args.expect) for (const end = Date.now() + SUGGESTIONS_MS; Date.now() < end && await quietly(() => callOnObject(tab, target.frame, target.objectId, listClosed));) await sleep(100);
    return {};
  }),

  key: (request) => actOnTab(request, async (tab, sending) => ({ pressed: await pressKeys(tab, request.args.keys, sending, (pressed) => request.note({ pressed: [...pressed] }), request.owner) })),

  navigate: (request) => {
    const { args, policy } = request;
    if (args.url) assertAllowed(args.url, policy);
    else if (!['back', 'forward', 'reload'].includes(args.action)) throw new BridgeError('INVALID_ARGUMENT', 'pass a url or an action', { next: 'action is back, forward or reload.' });
    return actOnTab(request, async (tab, sending) => {
      await emulateFocus(tab);
      request.note({ opened: false });
      if (request.awake) sending();
      const result = request.awake ? { loaded: await waitLoaded(tab, request.job) } : await navigate(tab, args, request.job, sending).catch((error) => {
        if (request.emptied && error.code === 'NAVIGATION_FAILED') error.next = `${error.next} The tab is empty now; browser_navigate {"action": "back"} brings its page back.`;
        throw error;
      });
      await assertReachable(tab).catch((error) => { throw new BridgeError(error.code, error.message, { next: error.next, data: { settled: true } }); });
      return { ...result, opened: true };
    }, { reachable: false });
  },

  dialog: (request) => {
    const { tabId, args, owner, job, policy } = request;
    return inOrder(tabId, job, async () => {
      assertAllowed((await tabInfo(tabId)).url, policy, true);
      await owners.requireControl(tabId, owner);
      return withSession(tabId, async (tab) => {
        tab.policy = policy;
        const { dialog, navigations } = tab;
        const began = Date.now();
        actionStarts(tabId); // what follows the answer is the agent's doing
        if (!dialog) throw new BridgeError('NO_DIALOG', 'no dialog is open on this tab', { next: 'Go on with the page.' });
        await send(tab, 'Page.handleJavaScriptDialog', { accept: args.accept !== false, ...(args.text !== undefined ? { promptText: String(args.text) } : {}) }, { duringDialog: true });
        for (let i = 0; i < 20 && tab.dialog === dialog; i += 1) await sleep(25);
        if (tab.dialog === dialog) tab.dialog = null;
        await tab.undoing; // the step that the question cut short lets go of the mouse
        // Leaving the page starts only after the answer.
        if (dialog.type === 'beforeunload' && args.accept !== false) for (let i = 0; i < 40 && tab.navigations === navigations; i += 1) await sleep(50);
        const after = await aftermath(tab, navigations, request.policy, args.expect ? undefined : began);
        const answer = { outcome: 'dispatched', tabId, answered: { type: dialog.type, accept: args.accept !== false }, after };
        if (args.expect && (args.expect.text || args.expect.selector || args.expect.url)) await lookFor(tab, args.expect, job, answer, false);
        Object.assign(after, besides(tab, began));
        answer.changes = await whatChanged(tab, owner, after, args.program);
        const newTabs = await openedTabs(tabId, policy);
        if (newTabs.length) after.newTabs = newTabs;
        return answer;
      }).finally(() => actionEnds(tabId));
    });
  },

  upload: (request) => actOnTab(request, async (tab, sending) => {
    const { args, owner } = request;
    let target;
    if (args.ref || args.target) target = await onTarget(request, tab, async (find) => fileFieldFor(tab, await find(), sending, (button) => request.note({ pressed: named(button) }), find));
    else if (tab.fileChooser) target = { ...tab.fileChooser };
    else target = await theOnlyFileField(tab);
    const result = await uploadFiles(tab, target, args.files, sending, (files) => { request.note({ files }); tab.fileChooser = null; });
    return result;
  }),

  // --- sent by the plugin, not by an agent ---

  async 'agent.end'({ args }) {
    await owners.ready();
    const freed = await owners.endAgent(args.agent);
    forgetSnapshots(undefined, args.agent);
    forgetTargets(undefined, args.agent);
    forgetClipboard(args.agent);
    await Promise.all([...freed.map(letGo), abilitiesAgentEnded(args.agent)]);
    return { released: freed.length };
  },

  async 'extension.reload'() {
    setTimeout(() => chrome.runtime.reload(), 200);
    return { reloading: true };
  },
};

Object.assign(commands, commentCommands, abilityCommands({ actOnTab, readTab, onTarget, targetOf }));

// Chrome gave a tab a new number; agents still know the old one.
const moved = new Map();
export function tabMoved(from, to) { moved.set(from, to); }
const currentId = (tabId) => { let id = tabId; for (let i = 0; i < 20 && moved.has(id); i += 1) id = moved.get(id); return id; };

export async function execute(message) {
  const command = Object.hasOwn(commands, message.op) ? commands[message.op] : null;
  if (!command) throw new BridgeError('UNKNOWN_COMMAND', `this extension does not know ${JSON.stringify(message.op)}`, { next: 'Reload the extension in chrome://extensions so it matches the plugin.' });
  const job = new Job(message.id, message.deadlineMs);
  jobs.set(message.id, job);
  try {
    await owners.ready();
    const owner = message.owner && message.owner.id ? message.owner : { id: 'cli', name: 'cli' };
    return await command({ op: message.op, tabId: currentId(message.tabId), args: message.args || {}, owner, policy: message.policy || {}, job });
  } finally { jobs.delete(message.id); }
}
