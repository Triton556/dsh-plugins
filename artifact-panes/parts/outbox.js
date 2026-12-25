// Takes what waits beside the message box along with the user's next message: annotations,
// answers given on a page, errors of a page. It only adds a block to the draft; sending is
// done by DSH, by the very press of the user.
//
// Nothing that waits may get lost, and no word of the user either. So everything here goes by
// what DSH did with the draft, never by a guess.

const DRAWN_MS = 40;    // the editor and the send button take over the new draft
const LOOK_MS = 60;
const REFUSED_MS = 500; // DSH starts sending at once; if it has not by now, it will not

const textOf = (draft) => String((draft && typeof draft === 'object' ? draft.text : draft) || '');

// items(): what waits now. sent(ids): these went out. encode(items): the block as text.
// find(text): { start, end, items } of a block in a text, or null. lead(items): words for a
// message without any.
export function createOutbox({ items, sent, encode, find, lead, later = (fn, ms) => setTimeout(fn, ms) }) {
  let going = false;

  // The words around a block, which stands in the draft as plain text when the user brought an
  // earlier message back with the arrow key.
  const wordsAround = (text, block) => [text.slice(0, block.start), text.slice(block.end)].map((part) => part.trim()).filter(Boolean).join('\n\n');

  return {
    get going() { return going; },

    // False: this press is no message that could take them along, so DSH gets it untouched. A
    // command would read the block as its argument: "/plan off" switched the plan mode on.
    takes(box) {
      if (going || !items().length || box.busy()) return false;
      const draft = box.read();
      return !(draft && draft.command) && !textOf(draft).trimStart().startsWith('/');
    },

    // box: { read, write, busy }, the draft as DSH offers it. press(): the user's press again.
    send(box, press, { begin = () => {}, end = () => {} } = {}) {
      const before = box.read();
      const text = textOf(before);
      const old = find(text);
      const waiting = items();
      const known = new Set(waiting.map((item) => item.id));
      const all = [...(old ? old.items.filter((item) => !known.has(item.id)) : []), ...waiting];
      const words = (old ? wordsAround(text, old) : text.replace(/\s+$/, '')) || lead(all);
      const whole = `${words}\n\n${encode(all)}`;
      // Quotes and references of the draft stay what they are: the block only follows them.
      const next = old || !before || typeof before !== 'object' ? whole : { ...before, text: whole };
      going = true;
      begin();
      box.write(next);
      const written = textOf(box.read());
      const finish = () => { going = false; end(); };
      if (!find(written)) { finish(); return; } // the draft cannot be written now

      let busy = false;
      let waited = 0;
      const look = () => {
        if (box.busy()) { busy = true; later(look, LOOK_MS); return; }
        const draft = textOf(box.read());
        const block = find(draft);
        if (!block) { sent(waiting.map((item) => item.id)); finish(); return; }
        if (!busy && waited < REFUSED_MS) { waited += LOOK_MS; later(look, LOOK_MS); return; }
        // Refused. The user gets the draft back as it was; if they already typed on, only the
        // block goes.
        box.write(draft === written ? before : wordsAround(draft, block));
        finish();
      };
      later(() => { press(); look(); }, DRAWN_MS);
    },
  };
}
