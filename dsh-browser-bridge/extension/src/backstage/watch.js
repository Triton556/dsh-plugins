// Runs in the hidden page and wakes the service worker when Chrome has stopped it.
//
// Chrome may stop a worker at any time. The worker cannot start itself again, only an event
// does, and without one the bridge was silent until the next alarm: 58 s in a test. This page
// lives on when the worker is stopped, hears at once that its port has closed, and opening a
// new port is such an event.

const FIRST_MS = 50;
const LONGEST_MS = 5000;     // a worker that fails at every start must not keep a processor busy
const STEADY_MS = 1000;      // a worker that lived this long did start well
const SIGN_OF_LIFE_MS = 20000; // Chrome counts 30 s without an event as idle

let waitMs = FIRST_MS;
let port = null;

function hold() {
  const since = Date.now();
  try { port = chrome.runtime.connect({ name: 'backstage' }); }
  catch { return; } // the extension was reloaded; its new page takes over
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // reading it keeps Chrome from logging an error
    port = null;
    waitMs = Date.now() - since > STEADY_MS ? FIRST_MS : Math.min(waitMs * 2, LONGEST_MS);
    setTimeout(hold, waitMs);
  });
}

hold();
setInterval(() => { try { port?.postMessage('here'); } catch { /* it is just closing */ } }, SIGN_OF_LIFE_MS);
