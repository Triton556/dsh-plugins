// Frames of a tab, including cross-site ones, and code execution inside them.
//
// Same-site frames share the tab's session; every cross-site frame has its own
// session and its own coordinates, so a frame always travels with its sessionId.
// Page code runs in an isolated world: it sees the DOM but not the page's
// variables, and the page cannot change what the bridge reads.

import { BridgeError } from './errors.js';
import { send } from './debugger.js';
import { frameProblem } from './policy.js';
import { sleep } from './util.js';

const MAX_FRAMES = 30;
const LATE_FRAMES_MS = 1000;
const WORLD = 'dsh-bridge';

const readable = (url) => /^(https?:|about:(blank|srcdoc)|blob:)/i.test(url || 'about:blank');

// Returns frames in document order: { sessionId, frameId, loaderId, url, parent }.
// Frames of sites the user closed are left out, named in `skipped` and listed in
// `closed`.
export async function listFrames(tab) {
  const frames = [];
  const skipped = [];
  const closed = [];
  let met = 0;
  const visit = async (sessionId) => {
    const { frameTree } = await send(tab, 'Page.getFrameTree', {}, { sessionId });
    // The page that holds a frame from another site is known by the session above.
    const above = (tab.children.get(sessionId) || { parent: '' }).parent;
    const walk = (node, parent) => {
      const { id, loaderId, url } = node.frame;
      met += 1;
      const problem = frameProblem(url, tab.policy);
      if (problem) { skipped.push(problem.message); closed.push({ frameId: id, problem, sessionId: node === frameTree ? above : sessionId }); return; }
      if (!readable(url) || frames.length >= MAX_FRAMES) { skipped.push(url.slice(0, 80)); return; }
      frames.push({ sessionId, frameId: id, loaderId, url, parent });
      for (const child of node.childFrames || []) walk(child, id);
    };
    // A frame from another site knows the frame it sits in.
    walk(frameTree, sessionId ? frameTree.frame.parentId || null : null);
  };
  await visit('');
  // Children of children appear in the order Chrome attached them.
  for (const [sessionId, child] of [...tab.children]) {
    try { await visit(sessionId); }
    catch (error) {
      // An advertising frame may vanish between two reads; the page is still fine.
      if (error.code === 'DIALOG_OPEN' || error.code === 'TAB_CLOSED') throw error;
      skipped.push('frame ' + child.frameId);
    }
  }
  const known = new Set(frames.map((frame) => frame.frameId));
  for (const frame of frames) {
    if (!frame.sessionId || known.has(frame.parent)) continue;
    const holder = tab.children.get(frame.sessionId);
    const above = holder && frames.find((item) => item.sessionId === holder.parent);
    frame.parent = above ? above.frameId : null;
    if (!above) skipped.push(frame.url.slice(0, 80));
  }
  return { frames: frames.filter((frame) => !frame.sessionId || frame.parent), skipped, closed, met };
}

// Chrome tells of a frame from another site a moment after the page has it. Returns the list
// once it holds as many frames as the page says it has.
export async function listAllFrames(tab) {
  for (const end = Date.now() + LATE_FRAMES_MS; ; await sleep(50)) {
    const all = await listFrames(tab);
    if (Date.now() > end || !all.frames.length || !(all.met <= await callInFrame(tab, all.frames[0], () => window.length))) return all;
  }
}

export function assertFrameAllowed(tab, frame) {
  const problem = frameProblem(frame.url, tab.policy, true);
  if (problem) throw problem;
}

async function worldOf(tab, frame) {
  const key = `${frame.sessionId}:${frame.frameId}:${frame.loaderId}`;
  if (!tab.worlds.has(key)) {
    const { executionContextId } = await send(tab, 'Page.createIsolatedWorld', { frameId: frame.frameId, worldName: WORLD }, frame);
    tab.worlds.set(key, executionContextId);
  }
  return { key, contextId: tab.worlds.get(key) };
}

async function inWorld(tab, frame, run) {
  for (let attempt = 0; ; attempt += 1) {
    const { key, contextId } = await worldOf(tab, frame);
    try { return await run(contextId); }
    catch (error) {
      // The context dies with its document. A frame that reloaded gets a new one.
      if (attempt > 0 || error.code !== 'CHROME_ERROR' || !/context/i.test(error.message)) throw error;
      tab.worlds.delete(key);
    }
  }
}

function unwrap(result) {
  if (result.exceptionDetails) {
    const details = result.exceptionDetails;
    throw new BridgeError('PAGE_SCRIPT_FAILED', String((details.exception && details.exception.description) || details.text).split('\n')[0].slice(0, 200));
  }
  const value = result.result ? result.result.value : undefined;
  if (value && value.refused) throw new BridgeError(value.refused, value.reason, { next: value.next, data: value.data });
  return value;
}

// Calls a self-contained function in the frame. A function reports a refusal by
// returning { refused: CODE, reason, next }.
export function callInFrame(tab, frame, fn, ...args) {
  return inWorld(tab, frame, async (contextId) => unwrap(await send(tab, 'Runtime.callFunctionOn', {
    functionDeclaration: fn.toString(), executionContextId: contextId,
    arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true,
  }, frame)));
}

// The same, but for a function that returns an element; gives its node id.
export function findInFrame(tab, frame, fn) {
  return inWorld(tab, frame, async (contextId) => {
    const { result } = await send(tab, 'Runtime.callFunctionOn', { functionDeclaration: fn.toString(), executionContextId: contextId }, frame);
    if (!result.objectId) return null;
    const { node } = await send(tab, 'DOM.describeNode', { objectId: result.objectId }, frame);
    return { objectId: result.objectId, backendNodeId: node.backendNodeId };
  });
}

export function objectOf(tab, frame, backendNodeId) {
  return inWorld(tab, frame, async (contextId) => {
    try {
      const { object } = await send(tab, 'DOM.resolveNode', { backendNodeId, executionContextId: contextId }, frame);
      return object.objectId;
    } catch (error) {
      if (error.code === 'CHROME_ERROR' && !/context/i.test(error.message)) return null;
      throw error;
    }
  });
}

// The same for a function that returns another element.
export async function elementFrom(tab, frame, objectId, fn, ...args) {
  const { result } = await send(tab, 'Runtime.callFunctionOn', {
    functionDeclaration: fn.toString(), objectId, arguments: args.map((value) => (value && value.objectId ? { objectId: value.objectId } : { value })),
  }, frame);
  if (!result || !result.objectId) return null;
  const { node } = await send(tab, 'DOM.describeNode', { objectId: result.objectId }, frame);
  return { objectId: result.objectId, backendNodeId: node.backendNodeId };
}

// Calls a function with `this` set to the element behind an object id.
export async function callOnObject(tab, frame, objectId, fn, ...args) {
  return unwrap(await send(tab, 'Runtime.callFunctionOn', {
    functionDeclaration: fn.toString(), objectId,
    arguments: args.map((value) => (value && value.objectId ? { objectId: value.objectId } : { value })),
    returnByValue: true, awaitPromise: true,
  }, frame));
}
