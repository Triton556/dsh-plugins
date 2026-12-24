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
// pictures and controls, and whether only its beginning is written out; then `rest`
// stands for the remainder. `title`: the heading above it, where that counts as well.

const lower = (list) => list.map((text) => text.toLowerCase());
const plain = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
// A text without its numbers. Signs stay: "▶" is not "⏹", and "+" is not "−".
export const numberless = (text) => text.toLowerCase().replace(/\d+(?:[.,:\s]+\d+)*/g, '#').replace(/\s+/g, ' ').trim();

export function identical(before, now) {
  const [a, b] = [lower(before.parts), lower(now.parts)];
  return a.join('\n') === b.join('\n') && lower(before.labels || []).join('\n') === lower(now.labels || []).join('\n') && (before.rest || 0) === (now.rest || 0)
    && Boolean(before.title) === Boolean(now.title) && (!before.title || identical(before.title, now.title));
}

// The same words, other numbers.
export const onlyNumbers = (before, now) => before.length === now.length && before.every((text, i) => numberless(text) === numberless(now[i]));

// How the words stand in a piece of text: as the whole of it, or inside. "Lamp" is a
// piece of its own in one row and stands inside "Lamp XL" in the next.
// Several words may be named for one row; then all of them have to stand there.
export function spot(said, pieces) {
  if (Array.isArray(said)) {
    const each = said.map((one) => spot(one, pieces));
    return each.length && each.every(Boolean) ? { alone: each.every((one) => one.alone), in: each.map((one) => one.in || '').join(' | ') } : null;
  }
  const words = plain(said);
  if (!words) return null;
  if (pieces.some((piece) => plain(piece) === words)) return { alone: true };
  const piece = pieces.find((text) => ` ${plain(text)} `.includes(` ${words} `));
  if (piece !== undefined) return { alone: false, in: numberless(piece) };
  // "B-1 Nord": the words of two cells side by side.
  return ` ${plain(pieces.join(' '))} `.includes(` ${words} `) ? { alone: false, in: 'several cells' } : null;
}

// Do the words the agent named still mean this row? They have to stand in it as they
// did before, and must not fit another row just as well. Returns null when they do,
// otherwise what is wrong.
export function rowProblem(then, here, others) {
  if (!here) return 'missing';
  if (then && !here.alone && (then.alone || then.in !== here.in)) return 'other';
  return others.some((there) => there && (there.alone || (!here.alone && there.in === here.in))) ? 'several' : null;
}
