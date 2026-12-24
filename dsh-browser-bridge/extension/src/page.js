// Reading, waiting, navigation and pictures of a page.

import { BridgeError } from './errors.js';
import { emulateFocus, send } from './debugger.js';
import { drawUntil } from './draw.js';
import { callInFrame, callOnObject, listAllFrames, listFrames } from './frames.js';
import * as inPage from './in-page.js';
import { assertAllowed, frameProblem } from './policy.js';
import { methodOf } from './requests.js';
import { sleep } from './util.js';

export const DEFAULT_WAIT_MS = 10000;
export const MAX_WAIT_MS = 60000;
const LOAD_MS = 15000;
const MAX_TEXT = 200000;
const FULL_PAGE_HEIGHT = 8000;

export async function readPageText(tab, target, { maxChars = 8000, offset = 0 } = {}) {
  const limit = Math.min(Math.max(Number(maxChars) || 8000, 200), 60000);
  const from = Math.max(Number(offset) || 0, 0);
  let whole;
  if (target) whole = (await callOnObject(tab, target.frame, target.objectId, inPage.readText, MAX_TEXT, 0)).text;
  else {
    const { frames } = await listFrames(tab);
    const parts = [];
    for (const [i, frame] of frames.entries()) {
      const { text } = await callInFrame(tab, frame, inPage.readText, MAX_TEXT, 0).catch((error) => {
        if (i === 0 || error.code === 'DIALOG_OPEN') throw error;
        return { text: '' };
      });
      if (text) parts.push(i === 0 ? text : `[frame ${frame.url.slice(0, 100)}]\n${text}`);
    }
    whole = parts.join('\n\n');
  }
  const text = whole.slice(from, from + limit);
  const end = from + text.length;
  return { text, from, total: whole.length, ...(end < whole.length ? { nextOffset: end } : {}) };
}

// Refuses an impossible wish before anything is sent to the page.
export async function checkWish(tab, want) {
  if (!want || !(want.text || want.selector || want.url)) throw new BridgeError('INVALID_ARGUMENT', 'there is nothing to wait for', { next: 'Pass text, selector or url.' });
  if (!want.selector) return;
  const { frames } = await listFrames(tab);
  if (!frames.length || await callInFrame(tab, frames[0], inPage.validSelector, want.selector)) return;
  throw new BridgeError('INVALID_SELECTOR', `this is not a CSS selector: ${JSON.stringify(want.selector.slice(0, 120))}`, { next: 'Fix the selector, or wait for visible text instead.' });
}

export async function alreadySo(tab, want) {
  return (await conditionMet(tab, want, 2000)) === !want.gone;
}

// `want`: { text, selector, url, gone }. Never holds the tab's queue by itself.
export async function waitFor(tab, want, job, timeoutMs = DEFAULT_WAIT_MS) {
  const limit = Math.min(Math.max(Number(timeoutMs) || DEFAULT_WAIT_MS, 100), MAX_WAIT_MS);
  const started = Date.now();
  for (;;) {
    job.check();
    const met = await conditionMet(tab, want, Math.max(500, Math.min(3000, limit - (Date.now() - started))));
    // Meanwhile the page may have moved to a site that is closed to agents. Then
    // even "it appeared" would tell something about that site.
    const { url } = await chrome.tabs.get(tab.tabId).catch(() => ({ url: '' }));
    if (/^https?:/i.test(url)) assertAllowed(url, tab.policy);
    if (met !== null && met !== Boolean(want.gone)) return { met: true, elapsedMs: Date.now() - started };
    if (Date.now() - started >= limit) return { met: false, elapsedMs: Date.now() - started };
    await sleep(120);
  }
}

// null: the page is changing right now or too busy to answer. That is no answer, neither
// "it is there" nor "it is gone".
export async function conditionMet(tab, want, timeoutMs) {
  try {
    const { frames } = await listFrames(tab);
    if (!frames.length) return null;
    if (want.url && !frames[0].url.includes(want.url)) return false;
    if (!want.text && !want.selector) return true;
    let unknown = false;
    for (const frame of frames) {
      const hit = await Promise.race([callInFrame(tab, frame, inPage.matches, { text: want.text, pattern: want.pattern, selector: want.selector }), sleep(timeoutMs).then(() => null)]);
      if (hit) return true;
      if (hit === null) unknown = true;
    }
    return unknown ? null : false;
  } catch (error) {
    if (['CHROME_ERROR', 'PAGE_SCRIPT_FAILED', 'PAGE_NOT_RESPONDING'].includes(error.code)) return null;
    throw error;
  }
}

// Ready to read: the document is parsed. Pictures and late requests may follow.
export async function waitLoaded(tab, job, timeoutMs = LOAD_MS) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    job.check();
    const info = await chrome.tabs.get(tab.tabId);
    if (!info.pendingUrl) {
      if (info.status === 'complete') return true;
      const { frameTree } = await send(tab, 'Page.getFrameTree').catch((error) => { if (error.code !== 'CHROME_ERROR') throw error; return { frameTree: null }; });
      if (frameTree && frameTree.frame.unreachableUrl) return true;
      if (frameTree && /^https?:/i.test(frameTree.frame.url)) {
        const state = await send(tab, 'Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }).catch(() => null);
        if (state && state.result && state.result.value !== 'loading') return true;
      }
    }
    await sleep(100);
  }
  return false;
}

export async function assertReachable(tab) {
  const { frameTree } = await send(tab, 'Page.getFrameTree');
  if (frameTree.frame.unreachableUrl) {
    throw new BridgeError('NAVIGATION_FAILED', `Chrome could not open ${frameTree.frame.unreachableUrl.slice(0, 200)}`, { next: 'Check the address and that the server is running.' });
  }
}

export async function navigate(tab, { url, action }, job, sending) {
  if (url) {
    sending();
    // The same address with a "#" would only be a jump inside the old page.
    const { frameTree: { frame: page } } = await send(tab, 'Page.getFrameTree');
    if (url.includes('#') && url === page.url + (page.urlFragment || '')) await send(tab, 'Page.navigate', { url: 'about:blank' });
    const result = await send(tab, 'Page.navigate', { url }, { timeoutMs: 30000 });
    if (result.errorText) {
      throw new BridgeError('NAVIGATION_FAILED', `Chrome could not open ${url.slice(0, 200)}: ${result.errorText}`, {
        next: result.errorText === 'net::ERR_ABORTED' ? 'The address may be a download, or the page cancelled the navigation.' : 'Check the address and that the server is running.', data: { settled: true },
      });
    }
  } else if (action === 'reload') {
    await assertSafeReload(tab);
    sending();
    await send(tab, 'Page.reload');
  } else {
    const { currentIndex, entries } = await send(tab, 'Page.getNavigationHistory');
    const entry = entries[currentIndex + (action === 'back' ? -1 : 1)];
    if (!entry) throw new BridgeError('NAVIGATION_FAILED', `there is no page to go ${action} to`, { next: 'Pass a url.' });
    if (!/^https?:/i.test(entry.url)) throw new BridgeError('NAVIGATION_FAILED', `the page ${action} is ${entry.url.slice(0, 80)}, which the bridge does not open`, { next: 'Pass a url.' });
    assertAllowed(entry.url, tab.policy);
    sending();
    await send(tab, 'Page.navigateToHistoryEntry', { entryId: entry.id });
  }
  await sleep(100);
  return { loaded: await waitLoaded(tab, job) };
}

const SCROLL_MS = 40000;
export const LIST_GROWS_MS = 2500;

// Chrome asks a person before it sends a form a second time, but not a program.
async function assertSafeReload(tab) {
  const [{ frameTree }, { currentIndex, entries }] = await Promise.all([send(tab, 'Page.getFrameTree'), send(tab, 'Page.getNavigationHistory')]);
  const method = await methodOf(tab.tabId, frameTree.frame.loaderId);
  // The page came while nobody was attached. The history knows that a form led here,
  // but not which kind, and a reload or an unloaded tab hides even that. A link to a
  // place in the page is an entry of its own.
  const address = (entry) => entry.url.split('#')[0];
  const here = entries.slice(0, currentIndex + 1).reverse();
  const others = here.findIndex((entry) => address(entry) !== address(here[0]));
  const perhaps = !method && here.slice(0, others < 0 ? undefined : others).some((entry) => ['form_submit', 'reload'].includes(entry.transitionType));
  if (method === 'POST' || perhaps) throw wouldResend(entries[currentIndex].url, tab.policy, perhaps);
}

export function wouldResend(url, policy, perhaps = false) {
  return new BridgeError('RELOAD_WOULD_RESEND', perhaps ? 'this page may have come from a sent form, and then reloading sends the form again' : 'this page came from a sent form, and reloading would send the form again', {
    next: frameProblem(url, policy) ? 'It belongs to a site the user closed to agents; go on with another page.' : `To see the current state open the address itself: browser_navigate with url ${JSON.stringify(url)}.`,
  });
}

// `by`: pixels, upwards when negative.
export async function scroll(tab, target, { to: where, pages = 1, by, expect } = {}, job) {
  const to = by === undefined ? where || 'down' : by < 0 ? 'up' : 'down';
  const amount = by === undefined ? Math.min(Math.max(Number(pages) || 1, 0.1), 50) : { pixels: Math.abs(Number(by) || 0) };
  const step = async (way) => {
    if (target) return callOnObject(tab, target.frame, target.objectId, inPage.scrollPage, way, amount);
    const { frames } = await listFrames(tab);
    return callInFrame(tab, frames[0], inPage.scrollPage, way, amount);
  };
  if (to === 'end') return scrollToEnd(tab, step, expect, job);
  const result = await step(to);
  // Give lazy lists one moment to add what comes next.
  await drawn(tab);
  await sleep(150);
  return result;
}

export async function screenshot(tab, target, { format = 'png', fullPage = false } = {}, controlled) {
  if (controlled) await emulateFocus(tab);
  await assertNothingClosed(tab, fullPage || Boolean(target));
  const params = { format, ...(format === 'jpeg' ? { quality: 80 } : {}) };
  if (target || fullPage) {
    const { cssContentSize: size, cssVisualViewport: view } = await send(tab, 'Page.getLayoutMetrics');
    if (fullPage) params.captureBeyondViewport = true;
    if (fullPage) params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), FULL_PAGE_HEIGHT), scale: 1 };
    else {
      if (target.frame.sessionId) throw new BridgeError('UNSUPPORTED_INPUT', 'one element of a frame from another site cannot be captured alone', { next: 'Take the screenshot without ref.' });
      await send(tab, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: target.backendNodeId }).catch(() => {});
      const now = (await send(tab, 'Page.getLayoutMetrics')).cssVisualViewport || view;
      const { quads } = await send(tab, 'DOM.getContentQuads', { backendNodeId: target.backendNodeId });
      if (!quads.length) throw new BridgeError('TARGET_HIDDEN', `${target.ref} has no visible area`, { next: 'Take the screenshot without ref.' });
      const xs = quads.flatMap((quad) => [quad[0], quad[2], quad[4], quad[6]]);
      const ys = quads.flatMap((quad) => [quad[1], quad[3], quad[5], quad[7]]);
      const x = Math.max(Math.min(...xs) - 4, 0), y = Math.min(...ys) - 4;
      params.clip = { x: x + now.pageX, y: Math.max(y + now.pageY, 0), width: Math.max(Math.max(...xs) - x + 4, 8), height: Math.min(Math.max(Math.max(...ys) - y + 4, 8), FULL_PAGE_HEIGHT), scale: 1 };
      params.captureBeyondViewport = y < 0 || y + params.clip.height > now.clientHeight || x + params.clip.width > now.clientWidth;
    }
  }
  const { data } = await drawUntil(tab, capture(tab, params));
  // Once more: in its first moment a frame is there and has no place on the page yet.
  await assertNothingClosed(tab, fullPage || Boolean(target));
  return { data, format, clipped: Boolean(fullPage && params.clip.height === FULL_PAGE_HEIGHT) };
}

// For everything that shows a page as a picture. `everywhere`: the whole page, not only the
// part in view.
export async function assertNothingClosed(tab, everywhere) {
  const { closed } = await listAllFrames(tab);
  for (const frame of closed) if (await frameShows(tab, frame, everywhere)) throw new BridgeError('SITE_BLOCKED', `the picture would show a part of a closed site (${frame.problem.message})`, { next: 'Read the page with browser_ax, which leaves that part out.' });
}

// Many pages carry a frame that nobody sees, for counting visits or against robots.
async function frameShows(tab, { frameId, sessionId }, everywhere) {
  try {
    const { backendNodeId } = await send(tab, 'DOM.getFrameOwner', { frameId }, { sessionId });
    const { quads } = await send(tab, 'DOM.getContentQuads', { backendNodeId }, { sessionId });
    const { cssLayoutViewport: view, cssVisualViewport: visual } = await send(tab, 'Page.getLayoutMetrics', {}, { sessionId });
    return quads.some((quad) => {
      const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]];
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      if (right - left < 3 || bottom - top < 3) return false;
      return everywhere ? right + visual.pageX > 0 && bottom + visual.pageY > 0 : right > 0 && bottom > 0 && left < view.clientWidth && top < view.clientHeight;
    });
  } catch (error) {
    if (error.code !== 'CHROME_ERROR') throw error;
    return !/box model|compute content quads/i.test(error.message); // no box: display none
  }
}

// Now and then Chrome never answers a capture, and a second request gets both
// answered. The first answer wins.
async function capture(tab, params) {
  const failures = [];
  let picture = null;
  const requests = [];
  for (let i = 0; i < 10 && !picture && failures.length <= i; i += 1) {
    requests.push(send(tab, 'Page.captureScreenshot', params, { timeoutMs: 20000 }).then((result) => { picture = picture || result; }, (error) => { failures.push(error); }));
    await Promise.race([...requests, sleep(900)]);
  }
  for (const request of requests) { if (picture) break; await request; }
  if (!picture) throw failures[0];
  return picture;
}

// Lists that load while scrolling: goes on until nothing more arrives, or until
// what the agent looks for is there.
async function scrollToEnd(tab, step, expect, job) {
  const until = Date.now() + SCROLL_MS;
  let last = await step('bottom');
  const start = last.top - last.moved;
  let rounds = 1;
  while (Date.now() < until) {
    job.check();
    if (expect && (await conditionMet(tab, expect, 2000)) === !expect.gone) return { ...last, moved: last.top - start, rounds, stopped: 'found' };
    const { height } = last;
    // The page notices the end of the list only when it comes into view, and only
    // in a drawn frame. So leave the end and come back until something arrives.
    for (const patience = Date.now() + LIST_GROWS_MS; last.height === height && Date.now() < patience;) {
      await step('up');
      await drawn(tab);
      await step('bottom');
      await drawn(tab);
      await sleep(60);
      last = await step('bottom');
    }
    if (last.height === height) return { ...last, moved: last.top - start, rounds, stopped: 'end' };
    rounds += 1;
  }
  return { ...last, moved: last.top - start, rounds, stopped: 'time' };
}

async function drawn(tab) {
  const { frames } = await listFrames(tab);
  await drawUntil(tab, callInFrame(tab, frames[0], inPage.framesDrawn));
}
