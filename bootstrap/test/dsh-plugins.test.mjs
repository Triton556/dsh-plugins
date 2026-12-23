// The install and update command on throwaway clones: a local "GitHub", a clone of
// it, and an empty DSH_HOME. The bridge address leads nowhere and nothing is
// registered, so the real Chrome and the real DSH stay out of it.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugins-test-')));
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const env = { ...process.env, DSH_HOME: '', DSH_PROFILE: '', DSH_BRIDGE_PIPE: 'dsh-bb-nowhere', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: path.join(base, 'none'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => { const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' }); assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`); return result.stdout.trim(); };

// The repository as it is on disk now, with changes that are not committed yet.
const source = path.join(base, 'source');
for (const file of git(repo, 'ls-files', '--cached', '--others', '--exclude-standard').split('\n')) {
  const from = path.join(repo, file);
  if (!fs.existsSync(from) || /^(docs|artifacts|tools)\//.test(file)) continue;
  fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
  fs.copyFileSync(from, path.join(source, file));
}
const oldSkill = path.join(source, 'bootstrap', 'skills', 'computer-use', 'SKILL.md');
fs.mkdirSync(path.dirname(oldSkill), { recursive: true });
fs.writeFileSync(oldSkill, 'the skill as it was shipped\n');
git(source, 'init', '-q', '-b', 'main');
git(source, 'add', '-A', '-f');
git(source, 'commit', '-qm', 'first version');
fs.rmSync(oldSkill);
git(source, 'commit', '-qam', 'the plugin brings its own skill');
const origin = path.join(base, 'origin.git');
git(base, 'clone', '-q', '--bare', source, origin);
git(source, 'remote', 'add', 'origin', origin);

let serial = 0;
function computer() {
  const place = path.join(base, `computer ${++serial}`); // a space, as in real paths
  const clone = path.join(place, 'plugins');
  const home = path.join(place, 'home');
  fs.mkdirSync(path.join(home, 'profiles', 'desktop'), { recursive: true });
  git(base, 'clone', '-q', origin, clone);
  const profile = (dependencies, bundles = []) => fs.writeFileSync(path.join(home, 'profiles', 'desktop', 'package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles } } }));
  profile({});
  const run = (command, ...options) => {
    const result = spawnSync(process.execPath, [path.join(clone, 'bootstrap', 'dsh-plugins.mjs'), command, '--no-register', `--home=${home}`, ...options], { cwd: place, env, encoding: 'utf8' });
    return { code: result.status, text: result.stdout + result.stderr };
  };
  return { clone, home, profile, run, head: () => git(clone, 'rev-parse', 'HEAD'), skill: (name) => path.join(home, '.dsh', 'skills', name, 'SKILL.md') };
}

function release(message, change) {
  change(source);
  git(source, 'add', '-A');
  git(source, 'commit', '-qm', message);
  git(source, 'push', '-q', 'origin', 'main');
}

test('install: writes the files, installs the update skill, names what is left', () => {
  const pc = computer();
  const { code, text } = pc.run('install');
  assert.equal(code, 1, text);
  const manifest = JSON.parse(fs.readFileSync(path.join(pc.clone, 'dsh-browser-bridge', 'host', 'com.dsh.browser.json'), 'utf8'));
  assert.ok(fs.existsSync(manifest.path));
  assert.match(fs.readFileSync(pc.skill('dsh-plugins-update'), 'utf8'), new RegExp(pc.clone.split(path.sep).join('/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(text, /Install dsh-artifact-panes: plugin_manager/);
  assert.match(text, /Install dsh-browser-bridge: plugin_manager/);
  assert.equal(/Install dsh-computer-use/.test(text), process.platform === 'win32');
  assert.match(text, /Install dsh-claude-style/);
  assert.equal(git(pc.clone, 'status', '--porcelain'), '', 'the clone stays clean');
});

test('check: linked plugins are recognised, another copy is reported', () => {
  const pc = computer();
  pc.profile({ 'dsh-artifact-panes': `link:${path.join(pc.clone, 'artifact-panes')}`, 'dsh-browser-bridge': 'link:/somewhere/else' });
  const { text } = pc.run('check');
  assert.match(text, /ok {3}dsh-artifact-panes/);
  assert.match(text, /dsh-browser-bridge is linked to another folder/);
});

test('update: brings the new version, keeps the way back, says what to restart', () => {
  const pc = computer();
  const before = pc.head();
  assert.match(pc.run('update').text, /Already the newest version/);
  release('artifact-panes: a visible change', (at) => fs.appendFileSync(path.join(at, 'artifact-panes', 'SKILL.md'), '\nnew line\n'));
  const look = pc.run('update', '--dry-run');
  assert.match(look.text, /artifact-panes: a visible change[\s\S]*nothing was changed/);
  assert.equal(pc.head(), before);
  const { text } = pc.run('update');
  assert.match(text, /a visible change/);
  assert.match(text, /Restart DeepSeek Harness/);
  assert.equal(pc.head(), git(source, 'rev-parse', 'HEAD'));
  assert.match(pc.run('rollback').text, /Back:/);
  assert.equal(pc.head(), before);
  assert.match(pc.run('rollback').text, /already is the version before/);
  pc.run('update');
  assert.equal(pc.head(), git(source, 'rev-parse', 'HEAD'), 'an update after a rollback works');
});

test('update: the new version finishes the job, not the old one', () => {
  const pc = computer();
  release('bootstrap: say hello', (at) => { const file = path.join(at, 'bootstrap', 'dsh-plugins.mjs'); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("  apply: () => apply(value('from')),", "  apply: () => { say('hello from the new version'); return apply(value('from')); },")); });
  assert.match(pc.run('update').text, /hello from the new version/);
});

test('update: stops at local changes, foreign commits, another branch and no network', () => {
  const changed = computer();
  release('something new', (at) => fs.writeFileSync(path.join(at, 'README.md'), 'new readme\n'));
  fs.writeFileSync(path.join(changed.clone, 'README.md'), 'my own notes\n');
  const stopped = changed.run('update');
  assert.equal(stopped.code, 2);
  assert.match(stopped.text, /nothing was overwritten[\s\S]*README\.md/);
  assert.equal(fs.readFileSync(path.join(changed.clone, 'README.md'), 'utf8'), 'my own notes\n');

  const ahead = computer();
  fs.writeFileSync(path.join(ahead.clone, 'README.md'), 'mine\n');
  git(ahead.clone, 'commit', '-qam', 'local work');
  release('more', (at) => fs.writeFileSync(path.join(at, 'README.md'), 'newer readme\n'));
  assert.match(ahead.run('update').text, /commits that GitHub does not have/);

  const elsewhere = computer();
  git(elsewhere.clone, 'switch', '-qc', 'work');
  assert.match(elsewhere.run('update').text, /git switch main/);

  const offline = computer();
  git(offline.clone, 'remote', 'set-url', 'origin', path.join(base, 'missing.git'));
  const head = offline.head();
  assert.match(offline.run('update').text, /could not be reached/);
  assert.equal(offline.head(), head);
});

test('old skill copy: an untouched one goes, an edited one stays', () => {
  const pc = computer();
  for (const [content, stays] of [['the skill as it was shipped\n', false], ['the skill as it was shipped\nmy addition\n', true]]) {
    fs.mkdirSync(path.dirname(pc.skill('computer-use')), { recursive: true });
    fs.writeFileSync(pc.skill('computer-use'), content);
    const { text } = pc.run('install');
    assert.equal(fs.existsSync(pc.skill('computer-use')), stays, text);
    assert.equal(/was edited by hand/.test(text), stays);
  }
});
