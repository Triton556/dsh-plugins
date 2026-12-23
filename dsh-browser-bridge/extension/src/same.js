// Is this still the row, card or button the agent saw?
//
// Pages reuse their elements: when an invoice is paid, the row "INV-1001" becomes the
// row "INV-1002", and the same Pay button would pay another one. Nothing in the texts
// says for sure which kind of change it was, and a wrong click is worse than one more
// question. So every change is shown to the agent once, with a new reference.
//
// Two changes must not ask again and again. A number that runs by itself: the bridge
// watches it for a moment and then knows how it goes on (runs, still). And what the
// agent's own input adds up in the row while it fills a form (ownDoing).
//
// A text is a list of parts, one per piece of text in the element. `cut` means that
// only its beginning is known.

const lower = (parts) => parts.map((text) => text.toLowerCase());
const letters = (text) => (text.toLowerCase().match(/\p{L}+/gu) || []).join(' ');

function within(few, many) {
  let found = 0;
  for (const item of many) if (item === few[found]) found += 1;
  return found === few.length;
}

export function identical(before, now) {
  const [a, b] = [lower(before.parts), lower(now.parts)];
  const length = before.cut && now.cut ? Math.min(a.length, b.length) : Math.max(a.length, b.length);
  return a.slice(0, length).join('\n') === b.slice(0, length).join('\n');
}

// The same words in every part, other numbers.
export function onlyNumbers(before, now) {
  return before.parts.length === now.parts.length && before.parts.every((text, i) => letters(text) === letters(now.parts[i]));
}

// A clock counts in sixties, so "1:59:58" and "1 h 59 min 58 s" become seconds.
function valueOf(text) {
  const numbers = text.match(/\d+(?:[.,]\d+)?/g) || [];
  if (!numbers.length || numbers.length > 3) return null;
  return numbers.reduce((sum, number) => sum * 60 + Number(number.replace(',', '.')), 0);
}

// Two looks at the same element, with nothing done in between: which parts run by
// themselves? { index: { value, rate, at } }, or null when something else changed.
export function runs(first, second, ms, at) {
  if (!onlyNumbers(first, second)) return null;
  const found = {};
  second.parts.forEach((text, i) => {
    if (text === first.parts[i]) return;
    const [from, to] = [valueOf(first.parts[i]), valueOf(text)];
    found[i] = { value: to, rate: from === null || to === null ? null : (to - from) / ms, at };
  });
  return Object.keys(found).length ? found : null;
}

// Only the running parts differ, and they are where they should be by now. A price
// goes up and down; then the other parts must be enough to know the row by.
export function still(before, now, others, at = Date.now()) {
  if (!before.running || !onlyNumbers(before, now)) return false;
  let sure = true;
  for (const [i, text] of now.parts.entries()) {
    if (text === before.parts[i]) continue;
    const run = before.running[i];
    if (!run) return false;
    const value = valueOf(text);
    const passed = at - run.at;
    if (run.rate === null || value === null || Math.abs(value - (run.value + run.rate * passed)) > Math.abs(run.rate) * (3000 + passed * 0.3)) sure = false;
  }
  if (sure) return true;
  const rest = lower(now.parts.filter((_, i) => !before.running[i]));
  return rest.some((text) => letters(text)) && !others.some((other) => within(rest, lower(other)));
}

// While a form is filled, its own row may add up a sum or drop a hint. The words stay
// in order, and what stayed tells the row from the ones beside it: a table that sorts
// itself anew puts another row here and this one beside it.
export function ownDoing(before, now, others) {
  const [wordsA, wordsB] = [before, now].map(({ parts }) => parts.map(letters).filter(Boolean));
  if (wordsA[0] !== wordsB[0]) return false;
  if (!(wordsA.length <= wordsB.length ? within(wordsA, wordsB) : within(wordsB, wordsA))) return false;
  const [a, b] = [lower(before.parts), lower(now.parts)];
  const kept = [];
  for (let i = 0, k = 0; i < a.length; i += 1) {
    const at = b.indexOf(a[i], k);
    if (at < 0) continue;
    kept.push(a[i]);
    k = at + 1;
  }
  return !others.some((other) => within(kept, lower(other)));
}
