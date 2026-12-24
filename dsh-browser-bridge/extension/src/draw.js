// Makes Chrome draw frames of a page where nothing moves.
//
// Screenshots and mouse moves are answered with the next frame. A tab in the background
// draws one frame in a second, so a click that waits for two of them took a second and
// more. While somebody records a tab, Chrome draws it at full speed, also in the
// background: so for the moment of the wait a recording of the smallest size runs, and its
// pictures are thrown away. A click takes 0.28 s that way (measured over 15 clicks).
//
// Should that not help, a fully transparent mark in the inspector layer makes a still page
// draw. The page itself is not touched by either, and nothing of it is visible.

import { send } from './debugger.js';
import { sleep } from './util.js';

const AT_ONCE_MS = 20;
const RECORDING_MS = 400; // by then a recording has brought many frames
const EVERY_MS = 40;
const SMALLEST = { format: 'jpeg', quality: 1, maxWidth: 32, maxHeight: 32 };

export async function drawUntil(tab, pending) {
  let done = false;
  const finished = pending.then(() => { done = true; }, () => { done = true; });
  await Promise.race([finished, sleep(AT_ONCE_MS)]);
  if (done) return pending;
  // Somebody may be recording this tab for the agent already.
  const recording = !tab.recording && await send(tab, 'Page.startScreencast', SMALLEST).then(() => true, () => false);
  try {
    await Promise.race([finished, sleep(RECORDING_MS)]);
    if (!done) await withMark(tab, () => done, finished);
  } finally { if (recording && !tab.gone && !tab.dialog && !tab.recording) await send(tab, 'Page.stopScreencast').catch(() => {}); }
  return pending;
}

async function withMark(tab, isDone, finished) {
  await send(tab, 'DOM.enable');
  await send(tab, 'Overlay.enable');
  for (let i = 0; !isDone(); i += 1) {
    await send(tab, 'Overlay.highlightRect', { x: 0, y: 0, width: 1 + (i % 2), height: 1, color: { r: 0, g: 0, b: 0, a: 0 } });
    await Promise.race([finished, sleep(EVERY_MS)]);
  }
  if (!tab.gone && !tab.dialog) await send(tab, 'Overlay.disable').catch(() => {});
}
