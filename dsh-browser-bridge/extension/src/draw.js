// Makes Chrome draw frames of a page where nothing moves.
//
// Screenshots and mouse moves are answered with the next frame. A still page may
// not draw one for seconds, or ever. A fully transparent mark in the inspector
// layer makes it draw; the page is not touched and the mark is never visible.

import { send } from './debugger.js';
import { sleep } from './util.js';

const AT_ONCE_MS = 60;
const EVERY_MS = 40;

export async function drawUntil(tab, pending) {
  let done = false;
  const finished = pending.then(() => { done = true; }, () => { done = true; });
  await Promise.race([finished, sleep(AT_ONCE_MS)]);
  if (!done) {
    await send(tab, 'DOM.enable');
    await send(tab, 'Overlay.enable');
    for (let i = 0; !done; i += 1) {
      await send(tab, 'Overlay.highlightRect', { x: 0, y: 0, width: 1 + (i % 2), height: 1, color: { r: 0, g: 0, b: 0, a: 0 } });
      await Promise.race([finished, sleep(EVERY_MS)]);
    }
    if (!tab.gone && !tab.dialog) await send(tab, 'Overlay.disable').catch(() => {});
  }
  return pending;
}
