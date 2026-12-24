// When do words name a text, and when only a part of another one? "B-3" is not "B-30",
// "Anna Berg" not "Anna Berg-Lind", "example.com" not "shop.example.com", "A+" not "A-".
//
// One function that uses nothing from outside of itself, because it runs in three places:
// in the extension, inside a page (in-page.js) and in the sandbox of programs, where
// plugin/program/words.mjs is a copy of this file (a test keeps the two the same).

export function wordRules() {
  const LETTER = '\\p{L}\\p{N}\\p{M}';
  // Written without spaces between the words, so a word may end anywhere.
  const FLOWING = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}ー';
  const letter = new RegExp(`[${LETTER}]`, 'u');
  const flowing = new RegExp(`[${FLOWING}]`, 'u');
  const digit = /\p{N}/u;
  // A letter of a script with spaces: next to one of these a word goes on.
  const GOES_ON = `(?![${FLOWING}])[${LETTER}]`;

  // The same text however it was typed: kinds of spaces, hyphens and quotes are one. A long
  // dash stands between two words, as in 12:30–14:00.
  const norm = (text) => String(text ?? '').normalize('NFC').replace(/[\u2010\u2011\u2212]/g, '-').replace(/[\u2012-\u2015]/g, ' - ').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c-\u201e\u00ab\u00bb]/g, '"')
    .replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim().toLowerCase();
  // Without the signs around it: "E-mail *" is "e-mail". A plus, minus or # that touches
  // the word belongs to it: "A+", "C#", "-10 %".
  const strip = (text) => norm(text).replace(/^(?:[^\p{L}\p{N}\p{M}+#-]|[+#-](?= ))+/u, '').replace(/(?:[^\p{L}\p{N}\p{M}+#-]|(?<= )[+#-])+$/u, '');
  const close = (text) => text.replace(/ ?- ?/g, '-');
  const same = (text, want) => { const wanted = close(norm(want)); return close(norm(text)) === wanted || close(strip(text)) === wanted; };

  const quoted = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replace(/-/g, ' ?- ?');
  // Finds the words as whole words in a text that went through norm(). `cell`: the text is
  // one cell or line, so "200" after "1 " belongs to the number 1 200.
  const pattern = (want, { cell = false } = {}) => {
    const wanted = norm(want); const chars = [...wanted];
    const [first, last] = [chars[0] ?? '', chars.at(-1) ?? ''];
    const before = !letter.test(first) || flowing.test(first) ? '' : `(?<!${GOES_ON})(?<![${LETTER}][-_'.@])${digit.test(first) ? '(?<!\\p{N}[,:/])' : ''}${cell && /^\d{3}(?!\d)/.test(wanted) ? `(?<!(?<![${LETTER}\\-_.])\\p{N}{1,3} )` : ''}`;
    const after = !letter.test(last) || flowing.test(last) ? '' : `(?!${GOES_ON})(?![-_'.@][${LETTER}])(?![+#])${digit.test(last) ? '(?![,:/]\\p{N})' : ''}${cell && /^\d{1,3}$/.test(wanted) ? '(?! \\p{N}{3}(?!\\p{N}))' : ''}`;
    // Between two words a page may put a sign that the agent left out: "Order 7: sent".
    return new RegExp(before + wanted.split(' ').map(quoted).join(`[^${LETTER}]{1,3}`) + after, 'u');
  };
  const has = (text, want) => Boolean(norm(want)) && pattern(want, { cell: true }).test(norm(text));

  // The text of a row put together from its cells, as the bridge shows rows: "B-30 Nord
  // overdue". It may be taken apart only where a cell ends, otherwise "Room 2" would fit
  // "Room 5" with "2 beds". Other cells may stand between. Returns the cells, or null.
  // A text cut with "…" may end inside a cell.
  const runs = (text, cells) => {
    const wanted = norm(text); const open = wanted.endsWith('...'); const whole = open ? wanted.slice(0, -3).trimEnd() : wanted;
    const pieces = [...new Set(cells.map(norm).filter((cell) => cell))];
    const ways = new Map([[0, []]]); // how far it goes -> the cells up to there
    for (let at = 0; at < whole.length; at += 1) {
      const way = ways.get(at);
      if (!way) continue;
      if (/[ ,;·|]/.test(whole[at])) { if (!ways.has(at + 1)) ways.set(at + 1, way); continue; }
      const rest = whole.slice(at);
      for (const cell of pieces) {
        const end = at + cell.length;
        if (rest.startsWith(cell) && (end === whole.length || /[ ,;·|]/.test(whole[end]))) { if (!ways.has(end)) ways.set(end, [...way, cell]); }
        else if (open && cell.startsWith(rest) && !ways.has(whole.length)) ways.set(whole.length, way.length ? way : [rest]);
      }
    }
    const found = ways.get(whole.length);
    return found && found.length ? found : null;
  };

  return { norm, strip, same, has, pattern, runs };
}
