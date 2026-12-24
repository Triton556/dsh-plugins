// Notices when a program is about to send the same thing a second time.
//
// A loop of attempts on a slow page saved a contact two times in a trial; in a shop it is a
// second order. A press counts as the same when the same button is pressed with the same
// values in the whole form, and nothing else was done in between: many people live in the
// same town, and whoever opened another record means that one. It is held back
// - when the form was filled in once more before it, or
// - when nobody knows whether the last press worked: its answer was lost, or what the
//   program expected of it did not come.
// Pressing "Next" five times in a row stays what it is.

const NEUTRAL = new Set(['scroll', 'hover']);
const isPress = (op, args) => op === 'click' || op === 'key' || (op === 'type' && Boolean(args.submit));

export function createAttempts() {
  const tabs = new Map(); // tab -> { values, refilled, last: { press, doubtful } }

  // Called for every step that does something, before it goes out. Returns a function for its
  // outcome: 'sent', 'doubtful', or 'refused' when nothing reached the page.
  return function begin(op, args, tabId) {
    const before = tabs.get(tabId) || { values: {}, refilled: false, last: null };
    const tab = { ...before, values: { ...before.values } };
    tabs.set(tabId, tab);
    for (const field of op === 'fill' ? args.fields : []) tab.values[JSON.stringify([field.name, field.row])] = field.value;
    if (op === 'type') tab.values[JSON.stringify(args.target || args.ref || 'the focus')] = args.text;
    if (op === 'fill' || op === 'type') tab.refilled = true;
    if (isPress(op, args)) {
      const press = JSON.stringify([op, args.target || args.keys || args.ref, Object.entries(tab.values).sort()]);
      const { last } = before;
      if (last && last.press === press && (tab.refilled || last.doubtful) && !args.again) {
        tabs.set(tabId, before);
        const values = Object.values(tab.values).filter((value) => typeof value === 'string' && value && value !== 'true' && value !== 'false').slice(0, 3).map((value) => JSON.stringify(value)).join(', ');
        throw Object.assign(new Error(last.doubtful ? 'this program pressed this before, and it is not known whether that worked' : `this program has filled in the same values and pressed this before (${values})`), { code: 'REPEATED' });
      }
      Object.assign(tab, { last: { press, doubtful: false }, refilled: false });
    } else if (!NEUTRAL.has(op) && op !== 'fill' && op !== 'type') tab.last = null;
    return (outcome) => {
      if (outcome === 'refused') tabs.set(tabId, before);
      else if (outcome === 'doubtful' && isPress(op, args)) tab.last.doubtful = true;
    };
  };
}
