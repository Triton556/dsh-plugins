// The hidden page of the extension. Chrome allows one, so everybody who needs a page shares
// it: watch.js, which wakes the service worker, and the maker of video files.

import { quietly } from '../util.js';

const PAGE = 'src/backstage/page.html';

// One after the other: a page that is just being made must not be made twice.
let door = Promise.resolve();
export function openBackstage() {
  const next = door.then(async () => {
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({ url: PAGE, reasons: ['WORKERS', 'BLOBS'], justification: 'Keeps the bridge reachable and makes video files of recorded tabs' });
  });
  door = next.catch(() => {});
  return next;
}

// Has to be called while the worker starts, or Chrome does not know what to wake it for.
export function listenToBackstage(onSign) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'backstage' || port.sender?.id !== chrome.runtime.id || port.sender.tab) return;
    port.onMessage.addListener(onSign);
  });
  quietly(openBackstage);
}
