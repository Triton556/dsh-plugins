// Waiting until a page has shown what a step brought about.
//
// Most pages answer a press at once and fetch the result afterwards. Whoever reads them in
// between sees the new filter above the old numbers, or "Saving…". Agents took that for
// "nothing happened" and looked again and again: some twenty steps in sixteen logs.
//
// So the bridge waits for the requests that began with the step. Older ones do not count,
// or a page that keeps a line open to its server would hold up every step.

import { send } from './debugger.js';
import { quietly, sleep } from './util.js';

const LIMIT_MS = 2000;
const DRAW_MS = 100; // from the answer of the server to the picture on the page
const FRESH_MS = 120;
const LOADED_MS = 1000; // pictures and advertisements may take much longer, and nobody needs them
const DATA = new Set(['xhr', 'fetch']);

const underWay = (tab, since) => [...tab.traffic.values()].some((one) => DATA.has(one.type) && one.begun >= since && one.ms === undefined && !one.left);

// The page answers when it is through with what the step set off, so a request or a new page
// that this brings is known by then. A pause alone was too short on a busy computer: of 240
// clicks on a link 2 were answered with the old page, or without the file that came.
export const caughtUp = (tab) => quietly(() => send(tab, 'Runtime.evaluate', { expression: '0' }, { timeoutMs: LIMIT_MS }));

// One request often leads to the next: saved, then the list again. Returns whether there
// was anything to wait for.
// `fresh`: a page has just come; what fetches its content begins a moment later, often only
// when everything is loaded.
export async function settled(tab, since, fresh) {
  if (fresh) {
    for (const until = Date.now() + LOADED_MS; Date.now() < until && !tab.dialog && !tab.gone && (await quietly(() => chrome.tabs.get(tab.tabId)))?.status === 'loading';) await sleep(30);
    await sleep(FRESH_MS);
  }
  const end = Date.now() + LIMIT_MS;
  let waited = false;
  await caughtUp(tab);
  while (Date.now() < end && !tab.dialog && !tab.gone && underWay(tab, since)) {
    while (Date.now() < end && !tab.dialog && !tab.gone && underWay(tab, since)) await sleep(30);
    await sleep(DRAW_MS);
    waited = true;
  }
  return waited;
}
