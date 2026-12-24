// The browsing history, with a made-up Chrome: what agents get of it, and what not.

import assert from 'node:assert/strict';
import { test } from 'node:test';

test('history: closed sites and values of keys stay out, the newest comes first', async () => {
  const asked = [];
  const at = Date.UTC(2026, 11, 20, 10);
  const visit = (url, title, later = 0) => ({ url, title, lastVisitTime: at + later, visitCount: 2 });
  globalThis.chrome = { history: { search: async (query) => { asked.push(query); return [visit('https://news.example/a?token=abc123&page=2', 'A'), visit('https://mybank.example/account', 'Bank', 5), visit('https://news.example/b', 'B', 60000), visit('chrome://settings/', 'Settings', 9)]; } } };
  const { commands } = await import('../extension/src/abilities/history.js');
  const { history } = commands();
  const { pages, total } = await history({ args: { match: 'news', days: 7 }, policy: { blockedSites: ['mybank.example'], readOnlySites: [] } });
  assert.deepEqual(pages.map((page) => page.url), ['https://news.example/b', 'https://news.example/a?token=…&page=2']);
  assert.deepEqual([total, asked[0].text, pages[0].visited, pages[0].times], [2, 'news', '2026-12-20T10:01', 2]);
  assert.ok(Math.abs(Date.now() - asked[0].startTime - 7 * 86400000) < 5000);
  delete globalThis.chrome.history;
  await assert.rejects(history({ args: {}, policy: {} }), { code: 'HISTORY_OFF' });
});
