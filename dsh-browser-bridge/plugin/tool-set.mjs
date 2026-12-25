// Which browser tools agents have: "script" is one tool, browser_run, that takes short
// programs; "separate" is one tool for each step. An agent gets one of the two sets, never
// both: side by side they only make it choose, and it chose badly (DESIGN.md).

const SETS = ['script', 'separate'];

export function toolSet(config) {
  const wanted = config.tools ?? 'script';
  if (!SETS.includes(wanted)) throw new Error(`dsh-browser-bridge: tools is ${JSON.stringify(wanted)}; it can be "script" or "separate"`);
  return wanted;
}

// `offer[set](ctx)` registers a set in a context of its own. The old set is gone before the
// new one comes, also when the switch is pressed twice in a row.
export function createToolSwitch(ctx, offer) {
  let wanted = null; let shown = null; let scope = null; let closed = false;
  let turn = Promise.resolve();
  ctx.effect(() => () => { closed = true; }, 'dsh-browser-bridge: tool set');
  return function show(set) {
    wanted = set;
    turn = turn.then(async () => {
      if (closed || shown === wanted) return;
      const next = wanted;
      const old = scope; scope = null; shown = null;
      await old?.dispose();
      if (closed) return;
      scope = ctx.plugin({ name: `dsh-browser-bridge: ${next}`, apply: (inner) => offer[next](inner) });
      shown = next;
    }).catch(() => { /* DSH stopped the plugin meanwhile */ });
    return turn;
  };
}
