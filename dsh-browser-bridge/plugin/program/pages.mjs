// What an agent has seen of a page, so that a page printed again shows only what changed.
//
// In trials three of four programs that did something printed the whole page afterwards, 24
// times in one task, and nearly all of it was as before. Every line stays in the
// conversation and is paid for again with every later step.

const FULL_AGAIN = 12; // then the whole page once more: the first one may be long out of sight
const SMALL = 500;     // characters; below that a list of changes helps nobody

export function createPageMemory() {
  const seen = new Map(); // agent -> Map(tab and kind -> { lines, since })
  const pagesOf = (agent) => { if (!seen.has(agent)) seen.set(agent, new Map()); return seen.get(agent); };

  // `all`: the name of the call that prints everything.
  function show(agent, { tab, kind, text, whole = false }, all = `tab.${kind}({all: true})`) {
    const pages = pagesOf(agent); const key = `${tab} ${kind}`;
    const before = pages.get(key); const lines = text.split('\n').filter((line) => line.trim());
    const everything = () => { pages.set(key, { lines, since: 0 }); return text; };
    if (whole || !before || before.since >= FULL_AGAIN || text.length < SMALL) return everything();

    // Lines are compared as a bag: a row that moved is no change, its words say which it is.
    const left = new Map(); for (const line of before.lines) left.set(line, (left.get(line) || 0) + 1);
    const added = lines.filter((line) => { const count = left.get(line) || 0; if (count) left.set(line, count - 1); return !count; });
    const gone = before.lines.filter((line) => { const count = left.get(line) || 0; if (count) left.set(line, count - 1); return count > 0; });
    const size = [...added, ...gone].reduce((sum, line) => sum + line.length + 2, 0);
    if (size > text.length / 2) return everything();
    pages.set(key, { lines, since: before.since + 1 });
    if (!size) return `The page is as you saw it last${lines.every((line, i) => line === before.lines[i]) ? '' : ', only in another order'} (${lines.length} lines; ${all} prints them).`;
    return [`Only what changed since you saw this page last; ${lines.length - added.length} lines are as before (${all} prints everything):`, ...gone.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)].join('\n');
  }

  return { show, forget: (agent) => seen.delete(agent) };
}
