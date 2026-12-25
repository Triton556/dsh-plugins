// Was it the user? A page may open an address or answer a question only after the user pressed
// something in this very page, and once for a press. A page can ask at any time on its own, and
// an agent that tries its own page presses the same buttons; neither is a decision of the user.
//
// told() gets only what keeper.js reports, which counts only events of the browser itself.

const PRESS_MS = 120000; // people read "Really send?" and write a word into a prompt before the page answers
const LATE_MS = 200;     // the press and what the page made of it come by different ways
const AT_ONCE = 10;      // one button may answer several questions

export function createPress({ now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  let press = null;  // { at, used }
  let agent = -Infinity;

  // `what` once for a press. An unfinished answer is saved at every change.
  function may(what) {
    if (!press || now() - press.at > PRESS_MS) return false;
    if (what === 'draft') return true;
    if (press.used.has(what) || press.used.size >= AT_ONCE) return false;
    press.used.add(what);
    return true;
  }
  return {
    // again: the same press goes on. agent: the tools of the agent press now.
    told: (data) => {
      if (data.agent) { press = null; agent = now(); } else if (data.again && press) press.at = now(); else press = { at: now(), used: new Set() };
    },
    may,
    // Whoever tries the page need not be told that nothing was taken.
    get byAgent() { return now() - agent < 10000; },
    soon: (what) => new Promise((done) => { if (may(what)) done(true); else later(() => done(may(what)), LATE_MS); }),
  };
}
