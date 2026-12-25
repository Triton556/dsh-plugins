// Was it the user? A page may open an address or answer a question only after the user pressed
// something in this very page, and once for a press. A page can ask at any time on its own, and
// an agent that tries its own page presses the same buttons; neither is a decision of the user.
//
// told() gets only what keeper.js reports, which counts only events of the browser itself.

const PRESS_MS = 5000; // so long a press stands for what the page makes of it
const LATE_MS = 200;   // the press and what the page made of it come by different ways

export function createPress({ now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  let press = null;  // { at, used }
  let typed = -Infinity;

  function may(what) {
    // An unfinished answer is saved at every letter.
    if (what === 'draft') return now() - Math.max(typed, press ? press.at : -Infinity) <= PRESS_MS;
    if (!press || now() - press.at > PRESS_MS || press.used.has(what)) return false;
    press.used.add(what);
    return true;
  }
  return {
    told: ({ typing }) => { if (typing) typed = now(); else press = { at: now(), used: new Set() }; },
    may,
    soon: (what) => new Promise((done) => { if (may(what)) done(true); else later(() => done(may(what)), LATE_MS); }),
  };
}
