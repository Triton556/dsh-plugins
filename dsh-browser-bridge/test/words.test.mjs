// When words name a text, and when only a part of another one.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wordRules } from '../extension/src/words.js';

const { has, same, runs, pattern, norm } = wordRules();

test('words: whole words, whatever the writing', () => {
  for (const [text, want, yes] of [
    ['B-30 Nord', 'B-3', false], ['Sent for B-3.', 'B-3', true], ['Anna Berg-Lind', 'Anna Berg', false], ['anna.berg@example.com', 'berg@example.com', false], ['shop.example.com', 'example.com', false], ['example.com', 'example.com', true], ['0.1.2', '1.2', false], ['v 1.2', '1.2', true],
    ['1 200 ₽', '200 ₽', false], ['1 200 ₽', '1 200 ₽', true], ['1\u00a0200 ₽', '1 200 ₽', true], ['1 200', '1', false], ['B-30 128 EUR', '128 EUR', true], ['Total 5.50', 'Total 5', false], ['Total 5', 'Total 5', true], ['Total 5, thanks', 'Total 5', true],
    ['订单已保存', '已保存', true], ['正在加载中…', '加载中', true], ['订单1001已付款', '1001', true], ['订单10012已付款', '1001', false], ['C++ C# C', 'C', true], ['C++', 'C', false], ['A-', 'A+', false], ['A+', 'A+', true], ['+10 %', '-10 %', false], ['-10 %', '−10 %', true],
    ['दिन', 'दान', false], ['दिन', 'दिन', true], ['Мой отчёт.pdf'.normalize('NFD'), 'Мой отчёт.pdf', true], ['Order 7: sent', 'Order 7 sent', true], ['★ 4.6', '★', true], ['Not ready to ship', 'Ready to ship', true], ['12:30–14:00', '12:30', true], ['12:30', '12', false], ['12:30–14:00', '12:30-14:00', true], ['12:30–14:00', '12:30–14:00', true], ['well-known', 'well', false], ['10:00 - 11:30', '10:00–11:30', true], ['O’Neil', "O'Neil", true], ['Nord GmbH & Co KG', 'Nord GmbH', true],
    ['Saved: Boris Lind', 'Saved: Boris Lind', true], ['Page 1 of 6', 'Page 1', true], ['Page 10 of 60', 'Page 1', false], ['4101Ship', '4101', false], ['Saved', 'saved', true], ['Basket, 2 items', 'Basket, 2', true], ['3.0 stars', '3', false], ['Berg/Lind', 'Berg', true], ['2 beds', '2', true],
  ]) assert.equal(has(text, want), yes, `${text} | ${want}`);
});

test('words: the same text', () => {
  for (const [text, want, yes] of [
    ['E-mail *', 'E-mail', true], ['E-mail', 'E-mail *', false], ['Save…', 'Save', true], ['Save...', 'Save…', true], ['A-', 'A', false], ['A+', 'A', false], ['Discount (%)', 'Discount ($)', false], ['Discount (%)', 'Discount', true], ['Name:', 'name', true], ['× Close', 'Close', true], ['Approve all', 'Approve', false], ['+', '+', true], ['−', '+', false], ['(no name)', 'no name', true]
  ]) assert.equal(same(text, want), yes, `${text} | ${want}`);
});

test('words: a row put together from its cells is taken apart only where a cell ends', () => {
  for (const [text, cells, found] of [
    ['B-30 overdue', ['B-30', 'Nord', 'overdue'], ['b-30', 'overdue']],
    ['B-30, overdue', ['B-30', 'overdue'], ['b-30', 'overdue']],
    ['Room 2', ['Room 5', '2 beds'], null],
    ['Anna Berg', ['Thomas Berg', 'Anna Lind'], null],
    ['Order #1002', ['Order #', '1002', 'Order #1002'], ['order #1002']],
    ['Ticket 411 Anna Berg The printer in the roo…', ['Ticket 411', 'Anna Berg', 'The printer in the room is loud'], ['ticket 411', 'anna berg']],
    ['The printer in the roo…', ['The printer in the room is loud'], ['the printer in the roo']],
  ]) assert.deepEqual(runs(text, cells), found, text);
});

test('words: in a whole page a number beside another one stays a number of its own', () => {
  assert.ok(pattern('200 EUR').test(norm('Room 5 200 EUR')));
});
