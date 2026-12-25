// One debugger session per tab, opened on demand and closed when idle.
//
// Chrome shows its "started debugging" bar while any tab is attached. Attaching
// and detaching around every call would make that bar flicker and shift the page,
// and would drop the emulated focus, which closes open menus. So a tab stays
// attached between the calls of one agent and detaches after IDLE_DETACH_MS.

import { BridgeError } from './errors.js';
import { forgetRequests, noteRequest } from './requests.js';
import { quietly } from './util.js';

const PROTOCOL = '1.3';
export const IDLE_DETACH_MS = 60000;
const FIRST_ANSWER_MS = 5000;
const COMMAND_MS = 20000; // a computer busy with builds may need seconds for one command

const tabs = new Map(); // tabId -> TabSession
let onStoppedByUser = () => {};
let onDialog = () => {};
let onSessionStart = () => {};
let onSessionEnd = () => {};
let beforeFocus = () => {};

export function configureDebugger(handlers) {
  onSessionStart = handlers.onSessionStart || onSessionStart;
  onSessionEnd = handlers.onSessionEnd || onSessionEnd;
  beforeFocus = handlers.beforeFocus || beforeFocus;
  onStoppedByUser = handlers.onStoppedByUser || onStoppedByUser;
  onDialog = handlers.onDialog || onDialog;
}

class TabSession {
  constructor(tabId) {
    this.tabId = tabId;
    this.children = new Map();   // sessionId -> { frameId, parent } for cross-site frames
    this.worlds = new Map();     // sessionId:frameId:loaderId -> isolated world context
    this.dialog = null;          // the open JavaScript dialog, if any
    this.interrupts = new Set(); // reject functions of commands in flight
    this.focusEmulated = false;
    this.painted = new Set();    // frameId:loaderId of documents that take input
    this.fileChooser = null;     // a file field whose system dialog was held back
    this.intercepting = false;   // system file dialogs are held back
    this.policy = {};            // the site rules of the request that runs now
    this.requests = new Map();   // loaderId -> method of the page requests under way
    this.mainFrameId = null;
    this.navigations = 0;        // main-frame loads and same-document navigations seen
    this.loading = false;
    this.frameNews = 0;          // grows whenever a frame comes or changes its page
    this.busy = 0;
    this.keep = new Set();       // what in this tab lasts only as long as the session
    this.inherited = false;      // taken over from a stopped worker, for the open question only
    this.leaving = false;        // control has ended; the session goes with the last call
    this.recording = null;       // the film that is being made of it (abilities/video.js)
    this.hearers = new Set();    // abilities that listen to the events of this tab
    this.idleTimer = null;
    this.gone = null;            // BridgeError once the session is over
  }

  interrupt(error) {
    for (const reject of [...this.interrupts]) reject(error);
  }
}

function dialogError(tab) {
  const { type, message } = tab.dialog;
  return new BridgeError('DIALOG_OPEN', `the page shows a ${type} dialog: ${JSON.stringify(message.slice(0, 300))}`, {
    next: 'Answer it with browser_dialog; the page does nothing until then.',
    data: { dialog: { type, message } },
  });
}

function fromChrome(error, method) {
  if (error instanceof BridgeError) return error;
  let text = String((error && error.message) || error);
  try { text = JSON.parse(text).message || text; } catch { /* already plain text */ }
  if (/no tab with (given )?id/i.test(text)) return closedError();
  // Not "Node is detached from document", which is only about an element.
  if (/^detached|debugger is not attached|detached while|target closed|session with given id not found/i.test(text)) {
    return new BridgeError('SESSION_LOST', 'the connection to the page was lost', { next: 'Repeat the call; the bridge reconnects by itself.' });
  }
  return new BridgeError('CHROME_ERROR', `${method}: ${text}`.slice(0, 300));
}

export function closedError() {
  return new BridgeError('TAB_CLOSED', 'this tab is closed', { next: 'List tabs with browser_tabs or open a new one with browser_open.' });
}

// Every page command goes through here. It ends early when a dialog opens
// (Chrome answers nothing until the dialog is gone), when the tab closes, and
// when the page does not answer in time.
export async function send(tab, method, params = {}, { sessionId = '', timeoutMs = COMMAND_MS, duringDialog = false } = {}) {
  if (tab.gone) throw tab.gone;
  if (tab.dialog && !duringDialog) throw dialogError(tab);
  let timer;
  let interrupt;
  const stopped = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new BridgeError('PAGE_NOT_RESPONDING', `the page did not answer ${method} in ${timeoutMs} ms`, {
      next: 'The page may be busy or a dialog may be open in it. Wait a little and read the tab again.',
    })), timeoutMs);
    if (!duringDialog) { interrupt = reject; tab.interrupts.add(reject); }
  });
  const target = sessionId ? { tabId: tab.tabId, sessionId } : { tabId: tab.tabId };
  const command = Promise.resolve().then(() => chrome.debugger.sendCommand(target, method, params));
  command.catch(() => {});
  try { return await Promise.race([command, stopped]); }
  catch (error) {
    const known = fromChrome(error, method);
    // Whatever ended the session, the next call has to open a new one.
    if (known.code === 'SESSION_LOST' && !sessionId && !tab.gone) { end(tab, known); chrome.debugger.detach({ tabId: tab.tabId }).catch(() => {}); }
    throw known;
  } finally { clearTimeout(timer); if (interrupt) tab.interrupts.delete(interrupt); }
}

export function current(tabId) {
  return tabs.get(tabId) || null;
}

export function attachedTabs() {
  return [...tabs.keys()];
}

// Runs `fn` with an attached session and restarts the idle countdown afterwards.
export async function withSession(tabId, fn) {
  const tab = await open(tabId);
  clearTimeout(tab.idleTimer);
  tab.busy += 1;
  try { return await fn(tab); }
  finally {
    tab.busy -= 1;
    if (!tab.gone && tab.busy === 0) { if (tab.leaving || (tab.inherited && !tab.dialog)) detach(tabId); else scheduleDetach(tab); }
  }
}

// The control of a tab has ended. What it kept belonged to that agent and ends now, and the
// session as soon as nobody reads here any more. A phone view or a film without an owner
// would hold the session, and with it Chrome's bar over the tab of the user, for ever.
export async function letGo(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) { await dropKept(tabId); return; }
  tab.keep.clear();
  tab.recording = null;
  if (tab.busy) tab.leaving = true; else await detach(tabId);
}

function scheduleDetach(tab) {
  clearTimeout(tab.idleTimer);
  tab.idleTimer = setTimeout(() => {
    if (tab.busy > 0 || tab.dialog || tab.keep.size) scheduleDetach(tab);
    else detach(tab.tabId);
  }, IDLE_DETACH_MS);
}

async function open(tabId) {
  const known = tabs.get(tabId);
  if (known && !known.gone) { await known.ready; return known; }
  const tab = new TabSession(tabId);
  tabs.set(tabId, tab);
  tab.ready = start(tab);
  try { await tab.ready; } catch (error) {
    if (tabs.get(tabId) === tab) tabs.delete(tabId);
    throw error;
  }
  return tab;
}

// Chrome keeps the sessions of a worker that it has stopped, and nobody else would ever end them: the
// bar would stay over the page, and the user's own file buttons would stay held back.
// A page that asks something is different: only the session that saw the question can answer it.
const kept = new Map(); // tabId -> the question, until somebody works in that tab or it is answered
const noteOf = (tabId) => `dialog ${tabId}`;
const noteDialog = (tabId, dialog) => quietly(() => (dialog ? chrome.storage.session.set({ [noteOf(tabId)]: dialog }) : chrome.storage.session.remove(noteOf(tabId))));
const leftovers = (async () => {
  const [targets, notes] = await Promise.all([quietly(() => chrome.debugger.getTargets()), quietly(() => chrome.storage.session.get(null))]);
  await Promise.all((targets || []).filter((one) => one.attached && one.tabId).map(({ tabId }) => {
    const question = notes?.[noteOf(tabId)];
    if (question) { kept.set(tabId, question); return undefined; }
    return quietly(() => chrome.debugger.detach({ tabId }));
  }));
})();
async function dropKept(tabId) {
  await leftovers;
  if (kept.delete(tabId)) await quietly(() => chrome.debugger.detach({ tabId }));
}

async function start(tab) {
  await leftovers;
  const question = kept.get(tab.tabId);
  if (question) {
    kept.delete(tab.tabId);
    tab.inherited = true;
    onSessionStart(tab);
    tab.dialog = question;
    return;
  }
  await attach(tab);
  onSessionStart(tab);
  try {
    // While a new tab leaves its empty page, Chrome now and then loses a command without a word.
    try { await prepare(tab, FIRST_ANSWER_MS); }
    catch (error) {
      if (error.code !== 'PAGE_NOT_RESPONDING' || tab.gone) throw error;
      await quietly(() => chrome.debugger.detach({ tabId: tab.tabId }));
      await attach(tab);
      await prepare(tab, COMMAND_MS);
    }
  } catch (error) {
    // Nobody would ever detach a session that did not get this far.
    tab.gone = error;
    await chrome.debugger.detach({ tabId: tab.tabId }).catch(() => {});
    throw error;
  }
}

async function attach(tab) {
  try { await chrome.debugger.attach({ tabId: tab.tabId }, PROTOCOL); }
  catch (error) {
    // "Already attached": the service worker restarted while Chrome kept the session.
    // Chrome announces the frames of other sites only to a fresh session.
    if (/already attached/i.test(String(error && error.message))) {
      try { await chrome.debugger.detach({ tabId: tab.tabId }); await chrome.debugger.attach({ tabId: tab.tabId }, PROTOCOL); }
      catch (again) { throw fromChrome(again, 'attach'); }
    } else {
      const known = fromChrome(error, 'attach');
      if (known.code !== 'CHROME_ERROR') throw known;
      throw new BridgeError('TAB_UNAVAILABLE', `Chrome does not let the bridge into this tab: ${known.message}`, { next: 'Use another tab.' });
    }
  }
}

async function prepare(tab, timeoutMs) {
  await Promise.all([
    // First and without waiting for the others: a request that a new page makes before this is
    // never seen, and then nobody waits for it (settle.js). The answers are not kept.
    send(tab, 'Network.enable', { maxTotalBufferSize: 100000, maxResourceBufferSize: 10000 }, { timeoutMs }),
    send(tab, 'Page.enable', {}, { timeoutMs }),
    send(tab, 'Inspector.enable', {}, { timeoutMs }),
  ]);
  const { frameTree } = await send(tab, 'Page.getFrameTree', {}, { timeoutMs });
  tab.mainFrameId = frameTree.frame.id;
  await autoAttach(tab, '');
}

function autoAttach(tab, sessionId) {
  return send(tab, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, { sessionId });
}

export async function detach(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  end(tab, new BridgeError('SESSION_LOST', 'the bridge disconnected from this tab', { next: 'Repeat the call.' }));
  try { await chrome.debugger.detach({ tabId }); } catch { /* already gone */ }
}

function end(tab, reason) {
  tab.gone = reason;
  clearTimeout(tab.idleTimer);
  if (tabs.get(tab.tabId) === tab) tabs.delete(tab.tabId);
  if (tab.dialog) noteDialog(tab.tabId, null);
  tab.interrupt(reason);
  onSessionEnd(tab);
}

// Makes the page behave as the focused, visible one without activating the tab:
// input is accepted, animation frames and lazy loading run. Without it Chrome
// ignores clicks and keys in a background tab of a visible window.
export async function emulateFocus(tab) {
  if (tab.focusEmulated) return;
  await beforeFocus(tab);
  await send(tab, 'Emulation.setFocusEmulationEnabled', { enabled: true });
  tab.focusEmulated = true;
}

export function listenToChrome() {
  chrome.debugger.onDetach.addListener((source, reason) => {
    const tab = source && tabs.get(source.tabId);
    if (reason === 'canceled_by_user') {
      if (tab) end(tab, stoppedError());
      onStoppedByUser(source.tabId);
      return;
    }
    if (tab) end(tab, reason === 'target_closed' ? closedError() : fromChrome(new Error('detached'), 'detach'));
  });

  chrome.debugger.onEvent.addListener((source, method, params) => {
    const tab = source && tabs.get(source.tabId);
    // The user has answered it before the agent asked again.
    if (!tab && method === 'Page.javascriptDialogClosed') { noteDialog(source.tabId, null); dropKept(source.tabId); }
    if (!tab) return;
    const sessionId = source.sessionId || '';
    for (const hear of [...tab.hearers]) hear(method, params || {}, sessionId);
    switch (method) {
      case 'Page.javascriptDialogOpening':
        tab.dialog = { type: params.type || 'alert', message: String(params.message || ''), defaultPrompt: params.defaultPrompt || '' };
        noteDialog(tab.tabId, tab.dialog);
        tab.interrupt(dialogError(tab));
        onDialog(tab.tabId);
        break;
      case 'Page.javascriptDialogClosed':
        tab.dialog = null;
        noteDialog(tab.tabId, null);
        if (tab.inherited) send(tab, 'Page.getFrameTree').then(({ frameTree }) => { tab.mainFrameId = frameTree.frame.id; }).catch(() => {});
        break;
      case 'Page.fileChooserOpened':
        tab.fileChooser = { frame: { sessionId, frameId: params.frameId }, backendNodeId: params.backendNodeId, multiple: params.mode === 'selectMultiple' };
        break;
      case 'Page.frameAttached':
        tab.frameNews += 1;
        break;
      case 'Page.frameDetached':
        if (tab.fileChooser && tab.fileChooser.frame.frameId === params.frameId) tab.fileChooser = null;
        break;
      // Comes once more for every redirect, so the last one counts.
      case 'Network.requestWillBeSent':
        if (params.type !== 'Document' || params.frameId !== tab.mainFrameId) break;
        if (tab.requests.size > 20) tab.requests.clear();
        tab.requests.set(params.loaderId, params.request.method);
        break;
      // A slow server: Chrome knows about the navigation long before it loads.
      case 'Page.frameRequestedNavigation':
        if (params.frameId === tab.mainFrameId && (params.disposition || 'currentTab') === 'currentTab') tab.loading = true;
        break;
      case 'Page.frameStartedNavigating':
      case 'Page.frameStartedLoading':
        if (params.frameId === tab.mainFrameId) tab.loading = true;
        break;
      case 'Page.frameNavigated':
        tab.frameNews += 1;
        // The field went with its page.
        if (tab.fileChooser && [tab.mainFrameId, tab.fileChooser.frame.frameId].includes(params.frame.id)) tab.fileChooser = null;
        if (params.frame.id === tab.mainFrameId) {
          tab.navigations += 1;
          const { loaderId } = params.frame;
          if (tab.requests.has(loaderId)) noteRequest(tab.tabId, loaderId, tab.requests.get(loaderId));
        }
        break;
      case 'Inspector.targetCrashed':
        if (!sessionId) {
          end(tab, new BridgeError('TAB_CRASHED', 'the page crashed', { next: 'Open it again with browser_navigate {"action": "reload"}, or in a new tab.' }));
          chrome.debugger.detach({ tabId: tab.tabId }).catch(() => {});
        }
        break;
      case 'Page.navigatedWithinDocument':
        if (params.frameId === tab.mainFrameId) tab.navigations += 1;
        break;
      case 'Page.domContentEventFired':
      case 'Page.loadEventFired':
        if (!sessionId) tab.loading = false;
        break;
      case 'Page.frameStoppedLoading':
        if (params.frameId === tab.mainFrameId) tab.loading = false;
        break;
      case 'Target.attachedToTarget':
        if (params.targetInfo.type !== 'iframe') break;
        tab.frameNews += 1;
        tab.children.set(params.sessionId, { frameId: params.targetInfo.targetId, parent: sessionId });
        // A frame can hold frames of further sites; each level attaches the next.
        send(tab, 'Page.enable', {}, { sessionId: params.sessionId }).catch(() => {});
        autoAttach(tab, params.sessionId).catch(() => {});
        break;
      case 'Target.detachedFromTarget':
        tab.children.delete(params.sessionId);
        break;
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    const tab = tabs.get(tabId);
    if (tab) end(tab, closedError());
    kept.delete(tabId);
    noteDialog(tabId, null);
    forgetRequests(tabId);
  });
}

export function stoppedError() {
  return new BridgeError('STOPPED_BY_USER', 'the user stopped browser control in Chrome', {
    next: 'Tell the user and ask before continuing. Once they agree, go on with browser_claim on a tab, or with browser_open and "resume": true.',
  });
}
