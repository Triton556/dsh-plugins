import test from 'node:test';
import assert from 'node:assert/strict';
import { createPress } from '../parts/press.js';

function world() {
  let time = 1000; const timers = [];
  const press = createPress({ now: () => time, later: (fn, ms) => timers.push([time + ms, fn]) });
  return { press, pass: (ms) => { time += ms; for (const one of timers.splice(0)) if (one[0] <= time) one[1](); else timers.push(one); } };
}

test('without a press nothing opens and nothing is answered', async () => {
  const { press, pass } = world();
  assert.equal(press.may('open'), false);
  const answer = press.soon('answer'); pass(300);
  assert.equal(await answer, false);
  press.told({ typing: true });
  assert.equal(press.may('answer'), false, 'letters are no press of a button');
  assert.equal(press.may('draft'), true);
});

test('one press opens one thing and gives one answer, for a few seconds', () => {
  const { press, pass } = world();
  press.told({});
  assert.deepEqual([press.may('open'), press.may('open'), press.may('answer'), press.may('answer')], [true, false, true, false]);
  press.told({}); pass(6000);
  assert.deepEqual([press.may('open'), press.may('answer'), press.may('draft')], [false, false, false]);
});

test('the answer may come before the press that made it', async () => {
  const { press, pass } = world();
  const answer = press.soon('answer');
  press.told({}); pass(300);
  assert.equal(await answer, true);
});
