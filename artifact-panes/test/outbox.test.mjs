// What waits at the message box goes out with a message, exactly once, and nothing is lost
// when DSH does something else with the draft. The box below behaves like the one of DSH: it
// locks the draft while it sends, empties it when the message went out, and leaves it when not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox } from '../parts/outbox.js';

const find = (text) => { const hit = /\[\[(.*?)\]\]/.exec(text); return hit ? { start: hit.index, end: hit.index + hit[0].length, items: hit[1].split(',').map((id) => ({ id })) } : null; };
const encode = (items) => `[[${items.map(({ id }) => id).join(',')}]]`;

function chat({ ids = ['a'], text = '', extra = {}, accepts = true, takes = 300 } = {}) {
  let clock = 0; const timers = [];
  const later = (fn, ms) => { timers.push({ at: clock + ms, fn }); };
  const own = { waiting: ids.map((id) => ({ id })), messages: [], draft: { text, ...extra }, phase: 'plain', marks: [] };
  own.run = (ms) => { const end = clock + ms; for (;;) { timers.sort((a, b) => a.at - b.at); if (!timers.length || timers[0].at > end) break; const { at, fn } = timers.shift(); clock = at; fn(); } clock = end; };
  own.box = {
    read: () => own.draft,
    write: (draft) => { if (own.phase === 'plain') own.draft = typeof draft === 'object' ? draft : { text: draft }; },
    busy: () => own.phase !== 'plain',
  };
  own.press = () => {
    if (own.phase !== 'plain' || !own.draft.text.trim()) return;
    if (accepts === 'never starts') return;
    const sent = own.draft; own.phase = 'sending';
    later(() => { own.phase = 'plain'; if (accepts) { own.messages.push(sent); own.draft = { text: '' }; } }, takes);
  };
  own.outbox = createOutbox({ items: () => own.waiting, sent: (gone) => { own.waiting = own.waiting.filter(({ id }) => !gone.includes(id)); }, encode, find, lead: (items) => `${items.length} waiting`, later });
  own.send = () => { if (!own.outbox.takes(own.box)) { own.press(); return false; } own.outbox.send(own.box, own.press, { begin: () => own.marks.push('begin'), end: () => own.marks.push('end') }); return true; };
  own.left = () => own.waiting.map(({ id }) => id).join();
  return own;
}

test('they go out with the words of the user, once', () => {
  const one = chat({ ids: ['a', 'b'], text: 'Fix it ' });
  one.send(); one.send(); one.run(1000);
  assert.deepEqual(one.messages.map(({ text }) => text), ['Fix it\n\n[[a,b]]']);
  assert.deepEqual([one.left(), one.draft.text, one.marks.join(), one.outbox.going], ['', '', 'begin,end', false]);
  const bare = chat();
  bare.send(); bare.run(1000);
  assert.equal(bare.messages[0].text, '1 waiting\n\n[[a]]', 'without words it gets some');
});

test('quotes and references of the draft stay what they are', () => {
  const quotes = [{ id: 'q' }];
  const one = chat({ text: '> sky\n\nis it?', extra: { quotes, references: [] }, accepts: false });
  one.send(); one.run(100);
  assert.deepEqual(one.draft, { text: '> sky\n\nis it?\n\n[[a]]', quotes, references: [] });
  one.run(1000);
  assert.deepEqual([one.draft, one.left()], [{ text: '> sky\n\nis it?', quotes, references: [] }, 'a'], 'refused: the draft as it was');
});

test('while another message is on its way, the press belongs to DSH', () => {
  const one = chat({ ids: [], text: 'first' });
  one.press();
  one.waiting = [{ id: 'late' }];
  assert.equal(one.send(), false);
  one.run(1000);
  assert.deepEqual([one.messages.map(({ text }) => text), one.left()], [['first'], 'late']);
});

test('a command never gets the block as its argument', () => {
  for (const [text, extra] of [['/plan off', {}], ['  /goal clear', {}], ['off', { command: { token: '/plan' } }]]) {
    const one = chat({ text, extra });
    assert.equal(one.send(), false, text); one.run(1000);
    assert.deepEqual([one.messages[0].text, one.left()], [text, 'a']);
  }
});

test('after a refusal the draft is free at once, and new words are kept', () => {
  const one = chat({ text: 'fix the header', accepts: false, takes: 100 });
  one.send(); one.run(150);
  assert.equal(one.outbox.going, true);
  one.draft = { text: `${one.draft.text} and the footer` };
  one.run(60);
  assert.deepEqual([one.draft.text, one.left(), one.outbox.going], ['fix the header\n\nand the footer', 'a', false]);
  const dead = chat({ text: 'x', accepts: 'never starts' });
  dead.send(); dead.run(700);
  assert.deepEqual([dead.draft.text, dead.left(), dead.outbox.going], ['x', 'a', false]);
});

test('one that comes while a message goes out waits for the next', () => {
  const one = chat({ text: 'x' });
  one.send(); one.run(100);
  one.waiting = [...one.waiting, { id: 'b' }];
  one.run(1000);
  assert.deepEqual([one.messages[0].text, one.left()], ['x\n\n[[a]]', 'b']);
});

test('an earlier message brought back takes the new ones along', () => {
  const one = chat({ ids: ['b'], text: 'look here\n\n[[a]]' });
  one.send(); one.run(1000);
  assert.deepEqual([one.messages[0].text, one.left()], ['look here\n\n[[a,b]]', '']);
  const refused = chat({ ids: ['b'], text: 'look here\n\n[[a]]', accepts: false });
  refused.send(); refused.run(1000);
  assert.deepEqual([refused.draft.text, refused.left()], ['look here\n\n[[a]]', 'b']);
});

test('a box that cannot be written sends nothing and loses nothing', () => {
  const one = chat({ text: 'x' });
  one.box.write = () => {};
  one.send(); one.run(1000);
  assert.deepEqual([one.messages, one.left(), one.outbox.going], [[], 'a', false]);
});
