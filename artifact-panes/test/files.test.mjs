// The files of a chat, read by the rule of DSH 0.3 and by the one of 0.4.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionFiles, pathBelow } from '../parts/files.js';
import { nativeTabMetadata } from '../tools/client.js';

const misread = { ok: false, error: { code: 'gateway/input-invalid', message: 'wire field "location" failed boundary validation' } };
const missing = { ok: false, error: { code: 'workspace-file/not-found' } };
// The two rules as DSH checks them: 0.3 takes a text, 0.4 an object with the whole path.
const rules = {
  old: (path) => (typeof path !== 'string' ? misread : path.endsWith('gone.html') ? missing : { ok: true, value: path }),
  now: (at) => (typeof at !== 'object' ? misread : !/^(?:[A-Z]:)?\//.test(at.path) ? { ok: false, error: { code: 'gateway/bad-request' } } : at.path.endsWith('gone.html') ? missing : { ok: true, value: at.path }),
};
function filesOf(rule, folder = 'C:\\Work\\shop') {
  const asked = [];
  const files = createSessionFiles({ rootOf: async () => folder, readBytes: async (id, path, options) => { asked.push(path); assert.deepEqual([id, options], ['s', {}]); return rules[rule](path); } });
  return { files, asked, read: async (path) => { const answer = await files.read({ sessionId: 's', path }); return answer.value ?? answer.error.code ?? answer.error.message; } };
}

test('DSH 0.4 gets whole paths in an object, and is asked once', async () => {
  const { files, asked, read } = filesOf('now');
  assert.equal(await read('.dsh/key.json'), 'C:/Work/shop/.dsh/key.json');
  assert.equal(await read('D:/other/page.html'), 'D:/other/page.html');
  assert.equal(await read('gone.html'), 'workspace-file/not-found');
  assert.equal(asked.length, 3);
  assert.equal(files.named('s', 'artifacts/a b.html'), 'C:/Work/shop/artifacts/a b.html');
});

test('DSH 0.3 gets the path as it is, and after the first answer nothing else', async () => {
  const { files, asked, read } = filesOf('old');
  assert.equal(await read('gone.html'), 'workspace-file/not-found');
  assert.equal(await read('artifacts/a.html'), 'artifacts/a.html');
  assert.deepEqual(asked, [{ path: 'C:/Work/shop/gone.html' }, 'gone.html', 'artifacts/a.html']);
  assert.equal(files.named('s', 'artifacts/a.html'), 'artifacts/a.html');
});

test('an unknown folder stops only what needs it', async () => {
  assert.equal(await filesOf('old', '').read('a.html'), 'a.html');
  const { read } = filesOf('now', '');
  assert.equal(await read('/srv/a.html'), '/srv/a.html');
  assert.match(await read('a.html'), /does not tell the folder/);
});

test('a page has one name for the list and the agent, however DSH calls it', async () => {
  const { files, read } = filesOf('now');
  await read('x.html');
  assert.equal(files.short('s', 'c:/work/shop/artifacts/a.html'), 'artifacts/a.html');
  assert.equal(files.short('s', 'C:/Work/shopping/a.html'), 'C:/Work/shopping/a.html');
  assert.equal(pathBelow('/srv/shop/', '/srv/shop/a.html'), 'a.html');
  assert.equal(pathBelow('/srv/shop', '/SRV/shop/a.html'), null);
  const tab = (id, path) => ({ id, kind: 'artifact', contentId: `dsh-resource://file/session/s/${path}` });
  const sidebar = { active: () => ({ id: 'one' }), tabsIn: () => [tab('one', 'C:/Work/shop/artifacts/a%20b.html'), tab('two', 'artifacts/c.html'), tab('three', 'D:/x/d.html')] };
  assert.deepEqual(nativeTabMetadata(sidebar, 's', files.short).map(({ id, path, safeKind }) => [id, path, safeKind]), [['one', 'artifacts/a b.html', 'artifact'], ['two', 'artifacts/c.html', 'artifact'], ['three', undefined, 'other']]);
});
