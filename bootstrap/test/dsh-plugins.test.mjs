// The install and update command on throwaway clones: a local "GitHub", a clone of
// it, and an empty DSH_HOME. The bridge address leads nowhere and nothing is
// registered, so the real Chrome and the real DSH stay out of it.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION } from '../../dsh-browser-bridge/plugin/broker.mjs';
import { bridgeAddress } from '../../dsh-browser-bridge/plugin/pipe.mjs';
import { loadedMarks, noteLoaded } from '../loaded-mark.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugins-test-')));
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const env = { ...process.env, DSH_HOME: '', DSH_PROFILE: '', DSH_BRIDGE_PIPE: 'dsh-bb-nowhere', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: path.join(base, 'none'),
  // Newer Git packs a repository in the background after a commit, and a clone that is made in
  // that moment misses files (Git 2.55 on macOS).
  GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0', GIT_CONFIG_NOSYSTEM: '1' };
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
const oldHost = path.join(source, 'dsh-browser-bridge', 'host', 'NativeHost.cs');
fs.writeFileSync(oldHost, '// the host of version one\n');
git(source, 'init', '-q', '-b', 'main');
const installer = path.join(source, 'bootstrap', 'dsh-plugins.mjs');
const installerText = fs.readFileSync(installer, 'utf8');
fs.rmSync(installer);
git(source, 'add', '-A', '-f');
git(source, 'commit', '-qm', 'version one, without an installer');
const versionOne = git(source, 'rev-parse', 'HEAD');
// Commits on the way that nobody ever used.
fs.rmSync(oldHost);
git(source, 'commit', '-qam', 'the new host, half-way');
fs.writeFileSync(installer, installerText);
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
  const words = (command, options) => [path.join(clone, 'bootstrap', 'dsh-plugins.mjs'), command, '--no-register', `--home=${home}`, ...options];
  const run = (command, ...options) => {
    const result = spawnSync(process.execPath, words(command, options), { cwd: place, env: { ...env, ...pc.env }, encoding: 'utf8' });
    return { code: result.status, text: result.stdout + result.stderr };
  };
  // For tests that play Chrome themselves while the command runs.
  const runBeside = (command, ...options) => new Promise((resolve) => {
    const child = spawn(process.execPath, words(command, options), { cwd: place, env: { ...env, ...pc.env } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { text += part; });
    child.on('close', () => resolve(text));
  });
  const link = (folder) => `link:${path.join(clone, folder)}`;
  const all = { 'dsh-artifact-panes': link('artifact-panes'), 'dsh-browser-bridge': link('dsh-browser-bridge/plugin'), 'dsh-computer-use': link('dsh-computer-use'), 'dsh-claude-style': '0.23.2' };
  const pc = { env: {}, clone, home, profile, all, run, runBeside, head: () => git(clone, 'rev-parse', 'HEAD'), skill: (name, folder = 'skills') => path.join(home, folder, name, 'SKILL.md') };
  return pc;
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
  assert.match(text, /Chrome does not know the host yet: after the user agrees, run: node "[^"]+setup\.mjs" register|Chrome uses the host of another copy/);
  assert.equal(git(pc.clone, 'status', '--porcelain'), '', 'the clone stays clean');
});

test('check: linked plugins are recognised, another copy is reported', () => {
  const pc = computer();
  pc.profile({ 'dsh-artifact-panes': `link:${path.join(pc.clone, 'artifact-panes')}`, 'dsh-browser-bridge': 'link:/somewhere/else' });
  const { text } = pc.run('check');
  assert.match(text, /ok {3}dsh-artifact-panes/);
  assert.match(text, /dsh-browser-bridge comes from another place/);
});

test('update: brings the new version, keeps the way back, says what to restart', () => {
  const pc = computer();
  const before = pc.head();
  pc.profile(pc.all);
  assert.match(pc.run('update').text, /Already the newest version/);
  release('artifact-panes: a visible change', (at) => fs.appendFileSync(path.join(at, 'artifact-panes', 'SKILL.md'), '\nnew line\n'));
  const look = pc.run('update', '--dry-run');
  assert.match(look.text, /artifact-panes: a visible change[\s\S]*nothing was changed/);
  assert.equal(pc.head(), before);
  const { text } = pc.run('update');
  assert.match(text, /a visible change/);
  assert.match(text, /The new version is in place[\s\S]*Left for the user[\s\S]*Restart DeepSeek Harness/);
  assert.equal(pc.head(), git(source, 'rev-parse', 'HEAD'));
  assert.match(pc.run('rollback').text, /Back:/);
  assert.equal(pc.head(), before);
  assert.match(pc.run('rollback').text, /already is the version before/);
  pc.run('update');
  assert.equal(pc.head(), git(source, 'rev-parse', 'HEAD'), 'an update after a rollback works');
});

test('restart: asked for until DSH has loaded the plugins again', () => {
  const pc = computer();
  pc.profile(pc.all);
  release('dsh-browser-bridge: something small', (at) => fs.appendFileSync(path.join(at, 'dsh-browser-bridge', 'plugin', 'SKILL.md'), '\nmore\n'));
  assert.match(pc.run('update').text, /Restart DeepSeek Harness/);
  assert.match(pc.run('check').text, /Restart DeepSeek Harness/, 'also in a later look');
  assert.match(pc.run('update').text, /Already the newest[\s\S]*Restart DeepSeek Harness/);
  const marks = path.join(pc.clone, '.dsh-plugins-loaded');
  const mark = (pid, startedAt) => { fs.mkdirSync(marks, { recursive: true }); fs.writeFileSync(path.join(marks, `${pid}.json`), JSON.stringify({ startedAt })); };
  mark(process.pid, Date.now() - process.uptime() * 1000);
  mark(999999, Date.now() + 1000);
  assert.match(pc.run('check').text, /Restart DeepSeek Harness/, 'another DSH that came and went changes nothing for the one that runs');
  mark(process.pid, Date.now() + 1000);
  assert.doesNotMatch(pc.run('check').text, /Restart DeepSeek Harness/);
  assert.equal(git(pc.clone, 'status', '--porcelain'), '');
});

test('plugins: what the user removed, declined or brought themselves stays so', () => {
  const pc = computer();
  const { 'dsh-claude-style': skin, ...all } = pc.all;
  pc.profile({ ...all, 'dsh-claude-style': skin });
  assert.doesNotMatch(pc.run('check').text, /Install |Update /);
  pc.profile(all);
  assert.match(pc.run('check').text, /left out by the user: dsh-claude-style/);
  for (const [have, says] of [['0.24.1', /ok {3}dsh-claude-style 0\.24\.1/], ['^0.22.0', /Update dsh-claude-style 0\.22\.0 → 0\.23\.2/], ['npm:@corp/dsh-claude-style@0.23.2', /ok {3}dsh-claude-style npm:/]]) {
    pc.profile({ ...all, 'dsh-claude-style': have });
    assert.match(pc.run('check').text, says);
  }
  const fresh = computer();
  assert.doesNotMatch(fresh.run('install', '--without=dsh-claude-style').text, /Install dsh-claude-style/);
  const later = fresh.run('check').text;
  assert.doesNotMatch(later, /Install dsh-claude-style/, 'and it is remembered');
  assert.match(later, /--with=dsh-claude-style offers it again/);
  assert.match(fresh.run('install', '--with=dsh-claude-style').text, /Install dsh-claude-style/);
  assert.match(fresh.run('check').text, /Install dsh-claude-style/);

  // Another profile, or the same one after a reset, starts from nothing.
  fs.mkdirSync(path.join(pc.home, 'profiles', 'second'), { recursive: true });
  fs.writeFileSync(path.join(pc.home, 'profiles', 'second', 'package.json'), '{}');
  assert.match(pc.run('install', '--profile=second').text, /Install dsh-artifact-panes[\s\S]*Install dsh-claude-style/);
  pc.profile({});
  assert.match(pc.run('check').text, /Install dsh-artifact-panes/);
});

test('rollback: never drops commits, and reaches a version without an installer', () => {
  const pc = computer();
  release('one more', (at) => fs.appendFileSync(path.join(at, 'artifact-panes', 'SKILL.md'), '\nmore\n'));
  pc.run('update');
  fs.appendFileSync(path.join(pc.clone, 'artifact-panes', 'SKILL.md'), '\nmy own line\n');
  assert.match(pc.run('rollback').text, /nothing was overwritten/);
  git(pc.clone, 'commit', '-qam', 'my own work');
  const mine = pc.head();
  assert.match(pc.run('rollback').text, /would drop these commits[^\n]*\n {2}\w+ my own work/);
  pc.run('install');
  assert.match(pc.run('rollback').text, /would drop these commits/, 'also after another command has run');
  assert.equal(pc.head(), mine);

  const old = computer();
  const now = old.head();
  git(old.clone, 'reset', '-q', '--hard', versionOne);
  const manifest = path.join(old.clone, 'dsh-browser-bridge', 'host', 'com.dsh.browser.json');
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, '{"path":"NativeHost.exe"}');
  git(old.clone, 'merge', '-q', '--ff-only', now);
  const oldCopy = old.skill('computer-use', '.dsh/skills');
  fs.mkdirSync(path.dirname(oldCopy), { recursive: true });
  fs.writeFileSync(oldCopy, 'the skill as it was shipped\n');
  assert.match(old.run('apply', `--from=${versionOne}`).text, /The new version is in place/);
  assert.ok(!fs.existsSync(oldCopy));
  assert.match(fs.readFileSync(manifest, 'utf8'), /launch/);
  assert.match(old.run('rollback').text, /earlier version are back[\s\S]*Reload[\s\S]*Restart/);
  assert.equal(old.head(), versionOne);
  assert.equal(fs.readFileSync(manifest, 'utf8'), '{"path":"NativeHost.exe"}');
  assert.equal(fs.readFileSync(oldCopy, 'utf8'), 'the skill as it was shipped\n', 'version one brings no skill of its own');
  // A skill the user wrote there meanwhile is theirs.
  git(old.clone, 'merge', '-q', '--ff-only', now);
  old.run('apply', `--from=${versionOne}`);
  fs.mkdirSync(path.dirname(oldCopy), { recursive: true });
  fs.writeFileSync(oldCopy, 'my own rules\n');
  old.run('rollback');
  assert.equal(fs.readFileSync(oldCopy, 'utf8'), 'my own rules\n');
  fs.rmSync(oldCopy);
  // The same with "update" after a pull by hand, as the README says it.
  fs.rmSync(path.join(old.clone, '.dsh-plugins-state.json'));
  git(old.clone, 'merge', '-q', '--ff-only', now);
  old.profile(old.all);
  assert.match(old.run('update').text, /The new version is in place[\s\S]*Restart DeepSeek Harness/);
  old.run('rollback');
  assert.equal(old.head(), versionOne, 'not to a commit on the way');
  // Without the memory of git it is the last version with the old host.
  fs.rmSync(path.join(old.clone, '.dsh-plugins-state.json'));
  git(old.clone, 'merge', '-q', '--ff-only', now);
  fs.rmSync(path.join(old.clone, '.git', 'ORIG_HEAD'));
  old.run('update');
  old.run('rollback');
  assert.equal(old.head(), versionOne, 'the same without ORIG_HEAD');
  // Forward again: everything has to be started anew.
  old.profile(old.all);
  git(old.clone, 'merge', '-q', '--ff-only', now);
  assert.match(old.run('update').text, /Already the newest[\s\S]*The new version is in place[\s\S]*Restart DeepSeek Harness/);
  // The next version comes by hand as well: back means one step, not two.
  for (const applied of [true, false]) {
    release('yet another', (at) => fs.appendFileSync(path.join(at, 'README.md'), '\nmore\n'));
    git(old.clone, 'pull', '-q', '--ff-only');
    if (applied) old.run('update');
    old.run('rollback');
    assert.equal(old.head(), now, applied ? 'after an update' : 'before one');
  }
  // Brought by hand and in use since: going back has to be noticed by DSH and Chrome.
  release('a fault', (at) => { for (const file of ['artifact-panes/SKILL.md', 'dsh-browser-bridge/extension/src/util.js']) fs.appendFileSync(path.join(at, file), '\n'); });
  git(old.clone, 'pull', '-q', '--ff-only');
  assert.match(old.run('rollback').text, /press Reload[\s\S]*Restart DeepSeek Harness/);
  // What came by hand counts as new for the update after it.
  release('panel by hand', (at) => fs.appendFileSync(path.join(at, 'artifact-panes', 'SKILL.md'), '\nmore\n'));
  old.run('update');
  fs.rmSync(path.join(old.clone, '.dsh-plugins-loaded'), { recursive: true, force: true });
  fs.writeFileSync(path.join(old.clone, '.dsh-plugins-state.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(old.clone, '.dsh-plugins-state.json'))), restartSince: undefined }));
  release('panel again', (at) => fs.appendFileSync(path.join(at, 'artifact-panes', 'SKILL.md'), '\nmore\n'));
  git(old.clone, 'pull', '-q', '--ff-only');
  release('only words', (at) => fs.appendFileSync(path.join(at, 'README.md'), '\nmore\n'));
  assert.match(old.run('update').text, /Restart DeepSeek Harness/);
});

test('update: the new version finishes the job, not the old one', () => {
  const pc = computer();
  release('bootstrap: say hello', (at) => { const file = path.join(at, 'bootstrap', 'dsh-plugins.mjs'); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("  update,\n  rollback,", "  update,\n  rollback,\n  ...(say('hello from the new version'), {}),")); });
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
  assert.match(ahead.run('update').text, /its own commits[\s\S]*local work/);

  const elsewhere = computer();
  git(elsewhere.clone, 'switch', '-qc', 'work');
  assert.match(elsewhere.run('update').text, /the clone is on "work"/);
  assert.match(elsewhere.run('rollback').text, /the clone is on "work"/);

  const offline = computer();
  git(offline.clone, 'remote', 'set-url', 'origin', path.join(base, 'missing.git'));
  const head = offline.head();
  assert.match(offline.run('update').text, /could not be fetched[\s\S]*missing\.git/);
  git(offline.clone, 'remote', 'set-url', 'origin', 'git@example.com:some/where.git');
  offline.env.GIT_SSH_COMMAND = 'echo "git@example.com: Permission denied (publickey)." >&2; exit 255 #';
  const { text } = offline.run('update');
  assert.match(text, /could not be fetched[\s\S]*publickey/);
  assert.doesNotMatch(text, /sandbox/, 'a missing key is not the sandbox');
  assert.equal(offline.head(), head);
});

test('old skill copy: an untouched one goes, an edited one stays', () => {
  const pc = computer();
  for (const folder of ['.dsh/skills', 'skills']) {
    const file = pc.skill('computer-use', folder);
    for (const [content, stays] of [['the skill as it was shipped\n', false], ['the skill as it was shipped\nmy addition\n', true]]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      const { text } = pc.run('install');
      assert.equal(fs.existsSync(file), stays, text);
      assert.equal(/was edited by hand/.test(text), stays);
    }
    fs.rmSync(file);
  }
});

const BRIDGE_VERSION = JSON.parse(fs.readFileSync(new URL('../../dsh-browser-bridge/plugin/package.json', import.meta.url), 'utf8')).version;

// Chrome with the extension, as far as the installer can tell.
async function playChrome({ agents = [], protocol = PROTOCOL_VERSION } = {}) {
  const chrome = { name: `dsh-bb-play-${process.pid}-${++serial}`, agents, protocol, loadedAt: 1, asked: [] };
  const answers = {
    'host.info': () => ({ version: BRIDGE_VERSION }),
    hello: () => ({ protocol: chrome.protocol, version: BRIDGE_VERSION, profile: 'p', loadedAt: chrome.loadedAt }),
    overview: () => ({ tabs: chrome.agents, userWrites: chrome.userWrites }),
    'extension.reload': () => { chrome.loadedAt = Date.now() + 1000; return {}; },
  };
  const address = bridgeAddress(chrome.name);
  if (process.platform !== 'win32') fs.mkdirSync(path.dirname(address), { recursive: true });
  const server = net.createServer((socket) => {
    let rest = '';
    socket.on('error', () => {});
    socket.on('data', (part) => {
      rest += part;
      for (let end; (end = rest.indexOf('\n')) >= 0; rest = rest.slice(end + 1)) {
        const { id, op } = JSON.parse(rest.slice(0, end));
        chrome.asked.push(op);
        socket.write(JSON.stringify(answers[op] ? { id, ok: true, data: answers[op]() } : { id, ok: false, error: { code: 'UNKNOWN_COMMAND', message: op } }) + '\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(address, resolve));
  after(() => server.close());
  return chrome;
}

test('reload: waits for agents and for a comment of the user, is not forgotten, and happens by itself later', async () => {
  // The second one is a release with another protocol: the handshake fails there.
  for (const protocol of [PROTOCOL_VERSION, 1]) {
    const chrome = await playChrome({ agents: [{ tabId: 5, agent: 'A1' }], protocol });
    const pc = computer();
    pc.profile(pc.all);
    pc.env.DSH_BRIDGE_PIPE = chrome.name;
    release('dsh-browser-bridge: extension only', (at) => fs.appendFileSync(path.join(at, 'dsh-browser-bridge', 'extension', 'src', 'util.js'), '\n'));
    assert.match(await pc.runBeside('update'), /[Pp]ress Reload/);
    assert.match(await pc.runBeside('check'), /[Pp]ress Reload/, 'a later look still says it');
    assert.match(await pc.runBeside('update'), /Already the newest[\s\S]*[Pp]ress Reload/);
    assert.ok(!chrome.asked.includes('extension.reload'), 'nobody was interrupted');
    if (protocol === 1) continue;
    Object.assign(chrome, { agents: [], userWrites: true });
    assert.match(await pc.runBeside('update'), /[Pp]ress Reload/);
    assert.ok(!chrome.asked.includes('extension.reload'), 'the words of the user stay');
    chrome.userWrites = false;
    const text = await pc.runBeside('update');
    assert.match(text, /Chrome reloads the extension/);
    assert.doesNotMatch(text, /press Reload/i);
    assert.doesNotMatch(await pc.runBeside('check'), /press Reload/i);
    assert.equal(chrome.asked.filter((op) => op === 'extension.reload').length, 1);
  }
});

test('install: another clone that Chrome uses is not replaced without asking', { skip: process.platform === 'win32' && 'the registry of this user stays out of the tests' }, () => {
  const pc = computer();
  pc.env.HOME = path.join(path.dirname(pc.home), 'user');
  const chrome = path.join(pc.env.HOME, ...(process.platform === 'darwin' ? ['Library', 'Application Support', 'Google', 'Chrome'] : ['.config', 'google-chrome']), 'NativeMessagingHosts');
  const launcher = path.join(pc.env.HOME, 'other clone', 'dsh-browser-bridge', 'host', 'launch.sh');
  for (const [file, text] of [[launcher, '#!/bin/sh\n'], [path.join(chrome, 'com.dsh.browser.json'), JSON.stringify({ path: launcher })]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  assert.match(pc.run('install').text, /already uses the bridge of another copy: .*other clone/);
});

test('mark: one per process, the dead ones go, and those from before a restart of the computer', () => {
  const folder = path.join(base, 'marks');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '999999.json'), JSON.stringify({ startedAt: Date.now() }));
  fs.writeFileSync(path.join(folder, `${process.ppid}.json`), '{"startedAt":1}');
  assert.deepEqual(loadedMarks(folder).map(({ alive }) => alive), [false, false]);
  noteLoaded(folder);
  const [mark, ...more] = loadedMarks(folder);
  assert.deepEqual([mark.pid, mark.alive, more.length], [process.pid, true, 0]);
  assert.ok(Math.abs(mark.startedAt - (Date.now() - process.uptime() * 1000)) < 2000);
});
