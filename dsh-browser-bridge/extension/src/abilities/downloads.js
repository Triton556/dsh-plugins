// Files that a page gives.
//
// Chrome's list of downloads does not say from which tab a file came. The debugger does:
// Page.downloadWillBegin arrives in the session of the tab within a millisecond of the
// entry in the list, with the same final address. Files land in the user's download folder;
// Chrome lets no extension choose another one.

import { BridgeError } from '../errors.js';
import { clickTarget } from '../input.js';
import { assertAllowed } from '../policy.js';
import { quietly, sleep } from '../util.js';

const START_MS = 8000; // a server may think about the file before it sends it
const TOGETHER_MS = 1500;
const DONE_MS = 60000;

const recent = []; // { id, at, url }
chrome.downloads?.onCreated.addListener((item) => { recent.push({ id: item.id, at: Date.now(), url: item.finalUrl || item.url }); if (recent.length > 50) recent.shift(); });

export function session(tab) {
  tab.downloads = [];
  tab.hearers.add((method, params) => { if (method === 'Page.downloadWillBegin') { tab.downloads.push({ at: Date.now(), url: params.url, name: params.suggestedFilename }); if (tab.downloads.length > 20) tab.downloads.shift(); } });
}

// For the answer to any step: files whose download it began.
export const begunSince = (tab, at) => (tab.downloads || []).filter((one) => one.at >= at).map((one) => one.name);

const listed = async (id) => (await chrome.downloads.search({ id }))[0];

async function entryOf({ at, url }) {
  for (const until = Date.now() + TOGETHER_MS; Date.now() < until; await sleep(50)) {
    const found = recent.filter((one) => Math.abs(one.at - at) < TOGETHER_MS).sort((a, b) => (b.url === url) - (a.url === url) || Math.abs(a.at - at) - Math.abs(b.at - at))[0];
    if (found) return found.id;
  }
  throw new BridgeError('DOWNLOAD_FAILED', 'the page began a download, but Chrome has no file for it', { next: 'Chrome may have asked the user, or blocked several files at once.' });
}

async function finished(id, policy, job, waitMs) {
  for (const until = Date.now() + waitMs; ; await sleep(100)) {
    job.check();
    const item = await listed(id);
    if (!item) throw new BridgeError('DOWNLOAD_FAILED', 'the file is no longer in the list of downloads');
    // The address may have led to another site than the one that was asked for.
    try { if (/^https?:/i.test(item.finalUrl || item.url)) assertAllowed(item.finalUrl || item.url, policy); }
    catch (error) { await quietly(() => chrome.downloads.cancel(id)); throw error; }
    if (item.state === 'interrupted') throw new BridgeError('DOWNLOAD_FAILED', `Chrome did not finish the file (${String(item.error || 'unknown').toLowerCase().replace(/_/g, ' ')})`);
    if (item.state === 'complete') return { id, path: item.filename, name: item.filename.split(/[\\/]/).pop(), size: item.fileSize > 0 ? item.fileSize : item.totalBytes, type: item.mime || '' };
    if (item.danger && !['safe', 'accepted'].includes(item.danger)) throw new BridgeError('DOWNLOAD_FAILED', `Chrome asks the user whether to keep ${JSON.stringify(item.filename.split(/[\\/]/).pop())}`);
    if (Date.now() > until) throw new BridgeError('DOWNLOAD_FAILED', `the file is not complete after ${Math.round(waitMs / 1000)} s: ${item.bytesReceived} of ${item.totalBytes > 0 ? item.totalBytes : '?'} bytes`);
  }
}

export const commands = ({ actOnTab, onTarget }) => ({
  download: (request) => actOnTab(request, async (tab, sending) => {
    const { args, policy, job } = request;
    const waitMs = Math.min(Number(args.timeoutMs) || DONE_MS, 90000);
    if (args.url) {
      assertAllowed(args.url, policy);
      sending();
      return { file: await finished(await chrome.downloads.download({ url: args.url }), policy, job, waitMs) };
    }
    const at = Date.now();
    if (args.ref || args.target) await onTarget(request, tab, async (find) => clickTarget(tab, await find(), {}, sending, find));
    // Without a target: the file that an earlier step has begun.
    const from = args.ref || args.target ? at : at - 120000;
    let begun;
    for (const until = Date.now() + (from === at ? START_MS : 500); !begun && Date.now() < until && !tab.dialog; await sleep(50)) begun = tab.downloads.findLast((one) => one.at >= from);
    if (!begun) throw new BridgeError('DOWNLOAD_NOT_STARTED', from === at ? `the click was sent, but no file came within ${START_MS / 1000} s` : 'no file was begun in this tab during the last two minutes', { data: { applied: false, clicked: from === at } });
    return { file: await finished(await entryOf(begun), policy, job, waitMs) };
  }),

  // The plugin has put the file into the working folder of the agent, so it goes from here.
  async 'download.moved'({ args }) {
    await quietly(() => chrome.downloads.removeFile(args.id));
    await quietly(() => chrome.downloads.erase({ id: args.id }));
    return { moved: true };
  },
});
