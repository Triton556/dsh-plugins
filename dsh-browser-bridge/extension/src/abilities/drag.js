// Dragging: cards, sliders, files between lists, drawing on a canvas; and clicks at a
// point, for pictures and maps that have no elements.
//
// A page can drag in two ways. With its own code it follows the mouse. With the drag and
// drop of the browser Chrome would start a real drag on the user's screen, so it is held
// back and carried out inside the page.

import { BridgeError } from '../errors.js';
import { send } from '../debugger.js';
import { drawUntil } from '../draw.js';
import { listFrames } from '../frames.js';
import { pointOn, readyForInput } from '../input.js';
import { quietly, sleep } from '../util.js';

const STEPS = 12;
const INTERCEPT_MS = 300;
const UNDO_MS = 3000; // a page that hangs gets it later, but nobody waits for that

// Until a question of the page is answered Chrome takes no commands for it. `tab.undoing`: the
// step that answers waits for this, or the next drag would begin in the middle of it.
function whenAnswered(tab, run) {
  if (!tab.dialog) return run();
  const hear = (method) => { if (method === 'Page.javascriptDialogClosed') { tab.hearers.delete(hear); tab.undoing = new Promise((resolve) => { setTimeout(() => resolve(run())); }); } };
  tab.hearers.add(hear);
  return undefined;
}

const mouse = (tab, frame, type, { x, y }, more = {}) => send(tab, 'Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), ...more }, frame);
const HELD = { button: 'left', buttons: 1 };

async function drag(tab, frame, from, to, sending) {
  let intercepted = null;
  let pressed = false;
  const hear = (method, params) => { if (method === 'Input.dragIntercepted') intercepted = params.data; };
  tab.hearers.add(hear);
  await send(tab, 'Input.setInterceptDrags', { enabled: true }, frame);
  try {
    await drawUntil(tab, mouse(tab, frame, 'mouseMoved', from));
    sending();
    pressed = true;
    await mouse(tab, frame, 'mousePressed', from, { ...HELD, clickCount: 1 });
    for (let i = 1; i <= STEPS && !intercepted; i += 1) {
      const move = mouse(tab, frame, 'mouseMoved', { x: from.x + ((to.x - from.x) * i) / STEPS, y: from.y + ((to.y - from.y) * i) / STEPS }, HELD);
      await drawUntil(tab, i < STEPS ? Promise.race([move, sleep(INTERCEPT_MS)]) : move);
    }
    for (const until = Date.now() + 60; !intercepted && Date.now() < until;) await sleep(20);
    if (intercepted) for (const type of ['dragEnter', 'dragOver', 'drop']) { await send(tab, 'Input.dispatchDragEvent', { type, x: Math.round(to.x), y: Math.round(to.y), data: intercepted }, frame); await sleep(30); }
    // The question that a drop brings may open a moment after it, and then the release does not
    // go out. So it counts only when it was answered; the drop is done by then, and a second
    // release does no harm. Without the browser's own dragging the release is the drop: when
    // that asks something, it has arrived.
    if (!intercepted) pressed = false;
    await mouse(tab, frame, 'mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
    pressed = false;
  } finally {
    tab.hearers.delete(hear);
    // With a button that is still down, or drags held back, the user could drag nothing here.
    const soon = { ...frame, timeoutMs: UNDO_MS };
    await whenAnswered(tab, async () => {
      if (pressed) await quietly(() => drawUntil(tab, mouse(tab, soon, 'mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 })));
      await quietly(() => send(tab, 'Input.setInterceptDrags', { enabled: false }, soon));
    });
  }
  return intercepted ? 'dropped' : 'moved';
}

async function inView(tab, { x, y }) {
  const { cssLayoutViewport: view } = await send(tab, 'Page.getLayoutMetrics');
  if (x < 0 || y < 0 || x >= view.clientWidth || y >= view.clientHeight) throw new BridgeError('INVALID_ARGUMENT', `the point ${Math.round(x)}, ${Math.round(y)} is outside of the visible part, which has ${view.clientWidth} x ${view.clientHeight}`);
}

export const commands = ({ actOnTab, onTarget, targetOf }) => ({
  drag: (request) => actOnTab(request, async (tab, sending) => {
    const { args, owner } = request;
    const place = async (what) => {
      const asked = { ...request, args: { program: args.program, saw: args.saw, ...what } };
      return onTarget(asked, tab, async (find) => find());
    };
    const start = await place(args.from);
    await readyForInput(tab, start.frame);
    let to;
    if (args.by) { const from = await pointOn(tab, start); to = { x: from.x + Number(args.by[0]), y: from.y + Number(args.by[1]) }; await inView(tab, to); return { target: { role: start.role, name: start.name }, drag: await drag(tab, start.frame, from, to, sending) }; }
    const end = await place(args.to);
    if (end.frame.frameId !== start.frame.frameId) throw new BridgeError('UNSUPPORTED_INPUT', 'the two stand in different frames of the page');
    // Bringing one into view may push the other out of it, so the first is asked again.
    to = await pointOn(tab, end);
    const from = await pointOn(tab, start);
    to = await pointOn(tab, end);
    const again = await pointOn(tab, start);
    if (Math.abs(again.y - from.y) > 1 || Math.abs(again.x - from.x) > 1) throw new BridgeError('TARGET_HIDDEN', 'the two are too far apart to be visible at the same time');
    return { target: { role: start.role, name: start.name }, drag: await drag(tab, start.frame, again, to, sending), onto: { role: end.role, name: end.name } };
  }),

  point: (request) => actOnTab(request, async (tab, sending) => {
    const [x, y] = request.args.at.map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new BridgeError('INVALID_ARGUMENT', 'a point is two numbers: [x, y]');
    const { frames, closed } = await listFrames(tab);
    // Nobody can tell whose frame lies under a point, so closed ones must not be there.
    if (closed.length) throw closed[0].problem;
    await readyForInput(tab, frames[0]);
    await inView(tab, { x, y });
    sending();
    await drawUntil(tab, mouse(tab, {}, 'mouseMoved', { x, y }));
    for (let n = 1; n <= (request.args.double ? 2 : 1); n += 1) { await mouse(tab, {}, 'mousePressed', { x, y }, { ...HELD, clickCount: n }); await mouse(tab, {}, 'mouseReleased', { x, y }, { button: 'left', buttons: 0, clickCount: n }); }
    return {};
  }),
});
