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
  assert.equal(press.may('draft'), false);
});

test('one press opens one thing and answers each question once, for two minutes', () => {
  const { press, pass } = world();
  press.told({});
  assert.deepEqual(['open', 'open', 'answer a', 'answer a', 'answer b', 'draft', 'draft'].map(press.may), [true, false, true, false, true, true, true]);
  press.told({ again: true });
  assert.equal(press.may('open'), false, 'the click at the end of a press is no second one');
  press.told({}); pass(60000);
  assert.equal(press.may('answer a'), true, 'the user read "Really send?" first');
  press.told({}); pass(130000);
  assert.deepEqual([press.may('open'), press.may('answer a'), press.may('draft')], [false, false, false]);
});

test('after a press of the agent there is none of the user', () => {
  const { press } = world();
  press.told({}); press.told({ agent: true });
  assert.deepEqual([press.may('answer a'), press.may('draft'), press.byAgent], [false, false, true]);
});

test('the answer may come before the press that made it', async () => {
  const { press, pass } = world();
  const answer = press.soon('answer');
  press.told({}); pass(300);
  assert.equal(await answer, true);
});
