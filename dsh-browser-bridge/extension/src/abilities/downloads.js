// Files that a page gives.
//
// Chrome's list of downloads does not say from which tab a file came. The debugger does:
// Page.downloadWillBegin arrives in the session of the tab within a millisecond of the
// entry in the list, with the same final address. Files land in the user's download folder;
// Chrome lets no extension choose another one.
//
// Nothing says which click a file belongs to, only when it began. So a click that brought no
// file in time is remembered, and the answer names every file as the page calls it.

import { BridgeError } from '../errors.js';
import { clickTarget } from '../input.js';
import { agentActs } from '../new-tabs.js';
import { ownerOf } from '../owners.js';
import { assertAllowed } from '../policy.js';
import { quietly, sleep } from '../util.js';

const START_MS = 8000; // a server may think about the file before it sends it
const TOGETHER_MS = 1500;
const DONE_MS = 60000;
const LONGEST_MS = 90000;
const RECENT_MS = 120000;

const recent = []; // { id, at, urls, taken }, what Chrome's list has got lately, of whomever
chrome.downloads?.onCreated.addListener((item) => { recent.push({ id: item.id, at: Date.now(), urls: [item.url, item.finalUrl] }); if (recent.length > 50) recent.shift(); });

// tab.downloads: { at, url, name, by, stays, id, fetched, running }. `by`: the agent it was
// fetched for. What the user fetches in a tab they lent has none and is not touched.
// `stays`: it came between two steps for a click that waited, so it may still be the
// user's, and only a copy of it is taken.
// tab.owed: { name, at }, the clicks that still wait for their file.
const stillOwed = (tab) => (tab.owed = tab.owed.filter(({ at }) => Date.now() - at < RECENT_MS));

export function session(tab) {
  tab.downloads = [];
  tab.owed = [];
  tab.hearers.add((method, params) => {
    if (method !== 'Page.downloadWillBegin') return;
    const during = agentActs(tab.tabId);
    noteFile(tab, { url: params.url, name: params.suggestedFilename, by: during || stillOwed(tab).length ? ownerOf(tab.tabId) : null, stays: !during });
  });
}

function noteFile(tab, file) {
  const begun = { at: Date.now(), ...file };
  tab.downloads.push(begun);
  if (tab.downloads.length > 20) tab.downloads.shift();
  return begun;
}

// For the answer to any step: files whose download it began and that nobody has fetched yet.
export const begunSince = (tab, at) => tab.downloads.filter((one) => one.at >= at && !one.fetched).map((one) => one.name);

const listed = async (id) => (await chrome.downloads.search({ id }))[0];
const nameOf = (item) => item.filename.split(/[\\/]/).pop();

// The address decides, and every entry belongs to one file. Something else that begins in the
// same second is the file of another agent or of the user, and a file that is fetched leaves the
// download folder.
async function entryOf({ at, url }) {
  for (const until = Date.now() + TOGETHER_MS; ; await sleep(50)) {
    const near = recent.filter((one) => !one.taken && Math.abs(one.at - at) < TOGETHER_MS).sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at));
    for (const one of near) {
      const item = one.urls.includes(url) ? null : await listed(one.id); // an address may lead on after the beginning
      if (!one.taken && (!item ? one.urls.includes(url) : [item.url, item.finalUrl].includes(url))) { one.taken = true; return one.id; }
    }
    if (Date.now() > until) throw new BridgeError('DOWNLOAD_FAILED', 'the page began a download, but Chrome has no file for it', { next: 'Chrome may have asked the user, or blocked several files at once.' });
  }
}

async function finished(begun, policy, job, waitMs) {
  begun.id ??= await entryOf(begun);
  for (const until = Date.now() + waitMs; ; await sleep(100)) {
    job.check();
    const item = await listed(begun.id);
    begun.running = item?.state === 'in_progress';
    if (!item) throw new BridgeError('DOWNLOAD_FAILED', 'the file is no longer in the list of downloads');
    // The address may have led to another site than the one that was asked for.
    try { if (/^https?:/i.test(item.finalUrl || item.url)) assertAllowed(item.finalUrl || item.url, policy); }
    catch (error) { await quietly(() => chrome.downloads.cancel(begun.id)); throw error; }
    if (item.state === 'interrupted') throw new BridgeError('DOWNLOAD_FAILED', `Chrome did not finish the file (${String(item.error || 'unknown').toLowerCase().replace(/_/g, ' ')})`);
    if (item.state === 'complete') { begun.fetched = true; return { id: begun.id, stays: begun.stays, path: item.filename, name: nameOf(item), called: begun.name || nameOf(item), size: item.fileSize > 0 ? item.fileSize : item.totalBytes, type: item.mime || '' }; }
    if (item.danger && !['safe', 'accepted'].includes(item.danger)) throw new BridgeError('DOWNLOAD_FAILED', `Chrome asks the user whether to keep ${JSON.stringify(nameOf(item))}`);
    if (Date.now() > until) throw new BridgeError('DOWNLOAD_RUNNING', `${JSON.stringify(begun.name || nameOf(item))} is not complete after ${Math.round(waitMs / 1000)} s: ${item.bytesReceived} of ${item.totalBytes > 0 ? item.totalBytes : '?'} bytes`);
  }
}

export const commands = ({ actOnTab, onTarget }) => ({
  download: (request) => actOnTab(request, async (tab, sending) => {
    const { args, owner, policy, job } = request;
    const waitMs = Math.min(Number(args.timeoutMs) || DONE_MS, LONGEST_MS);
    const at = Date.now();
    const clicked = Boolean(args.ref || args.target);
    const earlier = stillOwed(tab).map((one) => one.name);
    const soon = async (ms, find) => { for (const until = Date.now() + ms; ; await sleep(50)) { job.check(); const found = find(); if (found || tab.dialog || Date.now() > until) return found; } };
    let begun;
    if (args.url) {
      assertAllowed(args.url, policy);
      sending();
    } else if (clicked) {
      const name = await onTarget(request, tab, async (find) => { const target = await find(); await clickTarget(tab, target, {}, sending, find); return target.name; });
      begun = await soon(START_MS, () => tab.downloads.find((one) => one.at >= at && one.by === owner.id));
      if (tab.dialog) return {}; // the file comes after the answer, if at all
      if (!begun) {
        tab.owed.push({ name, at });
        throw new BridgeError('DOWNLOAD_NOT_STARTED', `the click was sent, but no file came within ${START_MS / 1000} s`, { data: { settled: true, clicked } });
      }
    } else {
      // Without a target: a file that an earlier step has begun, or the one a click still waits for.
      const mine = () => tab.downloads.filter((one) => one.by === owner.id && (one.running || one.at >= at - RECENT_MS));
      begun = await soon(earlier.length ? waitMs : 500, () => mine().findLast((one) => !one.fetched) || (!earlier.length && mine().at(-1)));
      if (!begun) throw new BridgeError('DOWNLOAD_NOT_STARTED', earlier.length ? `no file has come yet for the click on ${JSON.stringify(earlier[0])}` : 'no step of yours has begun a file in this tab during the last two minutes', { data: { settled: true } });
      if (begun.stays) tab.owed.shift();
    }
    // The click is done and the page has no more part in it: whatever happens to the file
    // from here on is known, and is no reason to ask whether the step happened.
    try {
      begun ??= noteFile(tab, { url: args.url, by: owner.id, id: await chrome.downloads.download({ url: args.url }) });
      const file = await finished(begun, policy, job, waitMs);
      return { file: { ...file, ...(clicked && earlier.length ? { perhapsOf: earlier } : {}) } };
    } catch (error) {
      const { code, message, next, data } = error instanceof BridgeError ? error : { code: 'DOWNLOAD_FAILED', message: `Chrome did not take the address (${error.message})` };
      throw new BridgeError(code, message, { next, data: { ...data, settled: true, clicked } });
    }
  }),

  // The plugin has put the file into the working folder of the agent, so it goes from here.
  async 'download.moved'({ args }) {
    await quietly(() => chrome.downloads.removeFile(args.id));
    await quietly(() => chrome.downloads.erase({ id: args.id }));
    return { moved: true };
  },
});
