// Is this still the row or card the agent saw?
//
// Pages reuse their elements: when a letter arrives, the row "Anna" becomes the row
// "Zed", and the same Delete button would delete another letter. But rows also live:
// a countdown runs, a total is added up, a hint or a submenu appears. So the text is
// not compared as a whole. The words must be the same, apart from some that were
// added or went; numbers may change; and what stayed must tell this row from the
// ones beside it.

const lower = (parts) => parts.map((text) => text.toLowerCase());
const lettersOf = (parts) => parts.map((text) => (text.toLowerCase().match(/\p{L}+/gu) || []).join(' ')).filter(Boolean);

// The longest list of items that both have in the same order.
function common(one, two) {
  const rows = Array.from({ length: one.length + 1 }, () => new Array(two.length + 1).fill(0));
  for (let i = one.length - 1; i >= 0; i -= 1) for (let k = two.length - 1; k >= 0; k -= 1) rows[i][k] = one[i] === two[k] ? rows[i + 1][k + 1] + 1 : Math.max(rows[i + 1][k], rows[i][k + 1]);
  const kept = [];
  for (let i = 0, k = 0; i < one.length && k < two.length;) {
    if (one[i] === two[k]) { kept.push(one[i]); i += 1; k += 1; } else if (rows[i + 1][k] >= rows[i][k + 1]) i += 1; else k += 1;
  }
  return kept;
}

function within(few, many) {
  let found = 0;
  for (const item of many) if (item === few[found]) found += 1;
  return found === few.length;
}

// `before` and `now` are lists of the texts inside, `others` those of the elements
// beside it. `cut`: only the beginning of a long text is known. `told`: the agent was
// already shown that a number here changes, or changes it by itself.
export function sameThing(before, now, others = [], { cut = false, told = false } = {}) {
  const [a, b] = [lower(before), lower(now)];
  if (a.join('\n') === b.join('\n')) return true;
  const [wordsA, wordsB] = [lettersOf(before), lettersOf(now)];
  if (wordsA[0] !== wordsB[0]) return false;
  const words = common(wordsA, wordsB);
  if (words.length < Math.min(wordsA.length, wordsB.length) * (cut ? 0.7 : 1)) return false;
  // "Order 1001" is not "Order 1002", but "Lamp, 9 s left" is "Lamp, 8 s left": it
  // depends on whether the rest is enough to know the row by.
  const kept = common(a, b);
  if (!others.length) return told || kept.length === Math.min(a.length, b.length);
  if (!others.some((other) => within(kept, lower(other)))) return true;
  return told && !others.some((other) => within(words, lettersOf(other)));
}
