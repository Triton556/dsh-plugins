// Is this still the row, card or button the agent saw?
//
// Pages reuse their elements: when an invoice is paid, the row "INV-1001" becomes the
// row "INV-1002", and the same Pay button would pay another one. Rules that guess from
// the texts which change is harmless were tried, and each of them pressed a wrong
// button in some ordinary page. So nothing is guessed: any change is shown to the agent
// with a new reference, and where a text never stands still the agent names the words
// that count.
//
// A text is { parts, labels, cut }: the pieces of text in an element, the names of its
// pictures and controls, and whether only its beginning is known.

const lower = (list) => list.map((text) => text.toLowerCase());
export const letters = (text) => (text.toLowerCase().match(/\p{L}+/gu) || []).join(' ');
const plain = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');

function within(few, many) {
  let found = 0;
  for (const item of many) if (item === few[found]) found += 1;
  return found === few.length;
}

export function identical(before, now) {
  const [a, b] = [lower(before.parts), lower(now.parts)];
  const length = before.cut && now.cut ? Math.min(a.length, b.length) : Math.max(a.length, b.length);
  return a.slice(0, length).join('\n') === b.slice(0, length).join('\n') && lower(before.labels || []).join('\n') === lower(now.labels || []).join('\n');
}

// The same words, other numbers.
export const onlyNumbers = (before, now) => before.length === now.length && before.every((text, i) => letters(text) === letters(now[i]));

// While a form is filled, hints appear in it and go away. Nothing that was there may
// become something else, and the old row must not stand beside this one now.
export function hintsOnly(before, now, others) {
  const [a, b] = [lower(before.parts), lower(now.parts)];
  return a[0] === b[0] && (within(a, b) || within(b, a)) && !others.some((other) => within(a, lower(other.parts)));
}

// Where the words stand: as a piece of their own, or inside a longer one. "Lamp" is a
// piece of its own in one row and stands inside "Lamp XL" in the next.
function spot(words, { parts, labels = [] }) {
  const pieces = [...parts, ...labels];
  if (pieces.some((piece) => plain(piece) === words)) return { alone: true };
  const holds = (piece) => ` ${plain(piece)} `.includes(` ${words} `);
  const piece = pieces.find(holds) || (holds(pieces.join(' ')) ? pieces.join(' ') : null);
  return piece === null ? null : { alone: false, in: letters(piece) };
}

// Do the words the agent named still mean this row? They have to stand in it as they
// did before, and must not fit another row just as well. Returns null when they do,
// otherwise what is wrong.
export function rowProblem(said, before, now, others) {
  const words = plain(said);
  const [then, here] = [before && spot(words, before), words ? spot(words, now) : null];
  if (!here) return 'missing';
  if (before && !then && !before.cut) return 'unseen';
  if (then && !here.alone && (then.alone || then.in !== here.in)) return 'other';
  const fits = (other) => { const there = spot(words, other); return Boolean(there && (there.alone || (!here.alone && there.in === here.in))); };
  return others.some(fits) ? 'several' : null;
}
