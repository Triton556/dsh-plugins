// The switch "Separate browser tools" on the page of the plugin in DSH, off by default.
// While it is on, agents get one tool for every kind of step instead of browser_run.
// It only says that it is there; index.js changes the set.

export const name = 'dsh-browser-bridge/separate-tools';
export const SWITCH = 'browserSeparateTools';
export const inject = [];

export function apply(ctx) {
  ctx.provide(SWITCH, true);
}
