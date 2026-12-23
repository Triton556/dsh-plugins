// Is this still the row, card or button the agent saw?
//
// Pages reuse their elements: when an invoice is paid, the row "INV-1001" becomes the
// row "INV-1002", and the same Pay button would pay another one. Rules that guess from
// the texts which change is harmless were tried, and each of them pressed a wrong
// button in some ordinary page. So nothing is guessed: any change is shown to the agent
// with a new reference, and where a text never stands still the agent names the words
// that count.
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

// Only for the hint in the answer.
export function onlyNumbers(before, now) {
  return before.parts.length === now.parts.length && before.parts.every((text, i) => letters(text) === letters(now.parts[i]));
}

// While a form is filled, hints appear in it and go away. Nothing that was there may
// become something else, and the old row must not stand beside this one now.
export function hintsOnly(before, now, others) {
  const [a, b] = [lower(before.parts), lower(now.parts)];
  return a[0] === b[0] && (within(a, b) || within(b, a)) && !others.some((other) => within(a, lower(other)));
}

// Do the words the agent named stand in the text, as whole words?
export function names(words, text) {
  const plain = (value) => (String(value).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
  const wanted = plain(words);
  return Boolean(wanted) && ` ${plain(text)} `.includes(` ${wanted} `);
}
