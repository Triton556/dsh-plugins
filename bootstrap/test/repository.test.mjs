// What agents and people read must match the code, and a public repository must
// not carry anything personal.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter((file) => file && fs.existsSync(path.join(root, file)));

const { TOOLS } = await import('../../dsh-browser-bridge/plugin/tools.mjs');
const { CATALOG } = await import('../../artifact-panes/tools/contracts.js');
const PLUGINS = {
  'dsh-browser-bridge/plugin': TOOLS.map((tool) => tool.name),
  'artifact-panes': CATALOG.map((tool) => tool.name).filter((name) => !['dsh_artifact_screenshot', 'dsh_ui_panel_open'].includes(name)), // not registered, see tools/host.js
  'dsh-computer-use': [...read('dsh-computer-use/index.js').matchAll(/^ {4}name: '(computer_[a-z]+)'/gm)].map(([, name]) => name),
};
// browser_run stands in for the separate browser tools and explains itself in its description.
const EVERY_TOOL = new Set([...Object.values(PLUGINS).flat(), 'browser_run']);

test('every plugin explains all of its tools in its own skill', () => {
  for (const [folder, names] of Object.entries(PLUGINS)) {
    assert.ok(names.length > 5, folder);
    const skill = read(`${folder}/SKILL.md`);
    const missing = names.filter((name) => !skill.includes(name));
    assert.deepEqual(missing, [], `${folder}/SKILL.md does not mention`);
  }
});

test('documents name only tools that exist', () => {
  const removedOnPurpose = /DESIGN|integration-fragments|docs\/|artifacts\/|CHANGELOG|computer-use\/(README|BROWSER-BRIDGE)|^README/;
  for (const file of files.filter((name) => /\.(md|txt)$/.test(name) && !removedOnPurpose.test(name))) {
    for (const [name] of read(file).matchAll(/\b(browser|computer|dsh_artifact|dsh_ui_panel)_[a-z]+\b/g)) {
      assert.ok(EVERY_TOOL.has(name) || /_$/.test(name), `${file} names ${name}`);
    }
  }
});

test('documents link only to what is there', () => {
  const broken = [];
  for (const file of files.filter((name) => name.endsWith('.md') && !/^docs\/|personal-skills/.test(name))) {
    for (const [, target] of read(file).matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (!fs.existsSync(path.join(root, path.dirname(file), target))) broken.push(`${file} -> ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});

// Artifact Panes said 1.0.0 through 55 changes, and nobody could tell whether an update had come.
test('a plugin that differs from main has a version of its own, and the changelog names it', (t) => {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const log = read('CHANGELOG.md');
  let main;
  try { main = git('merge-base', 'origin/main', 'HEAD').trim(); } catch { t.skip('main is not known here'); return; }
  for (const [folder, title] of [['dsh-browser-bridge', 'DSH Browser Bridge'], ['artifact-panes', 'Artifact Panes'], ['dsh-computer-use', 'DSH Computer Use']]) {
    const manifest = folder === 'dsh-browser-bridge' ? `${folder}/plugin/package.json` : `${folder}/package.json`;
    const { version } = JSON.parse(read(manifest));
    assert.ok(log.includes(`${title} ${version}`), `CHANGELOG.md says what is new in ${title} ${version}`);
    // Tests and notes for developers reach nobody's DSH.
    const changed = git('diff', '--name-only', main, '--', folder).split('\n').filter((file) => file && !/\/(test|docs)\/|(DESIGN|NOTES)\.md$/.test(file));
    if (changed.length) assert.notEqual(version, JSON.parse(git('show', `${main}:${manifest}`)).version, `${title} changed (${changed[0]}): raise its version`);
  }
});

test('skill headers can be read by a strict YAML reader', () => {
  for (const file of files.filter((name) => name.endsWith('SKILL.md'))) {
    const [, head] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(file)) || [];
    assert.ok(head, `${file} has a header`);
    for (const line of head.split(/\r?\n/)) {
      const [, , value] = /^([a-z-]+): (.*)$/.exec(line) || [];
      assert.ok(value, `${file}: ${line}`);
      assert.ok(/^".*"$/.test(value) || !/: |#/.test(value), `${file}: a value with a colon needs quotes`);
    }
  }
});

test('the three copies of skill.mjs are the same', () => {
  const copies = Object.keys(PLUGINS).map((folder) => read(`${folder}/skill.mjs`));
  assert.equal(new Set(copies).size, 1);
});

test('nothing personal in the files', () => {
  const personal = [/[A-Z]:[\\/]+Users[\\/]+(?!Example|<|%|\.\.\.|user\b|you\b|name\b|me\b|a\b)[\w-]+/i, /\/Users\/(?!a\b|runner|Example|<|\$|name|you|long|О)[\w-]+/, /[\w.]+@(gmail|list|mail|yandex)\.\w+/, /-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(ghp|gho|sk|xoxb)[-_][A-Za-z0-9]{16,}/];
  const found = [];
  for (const file of files.filter((name) => /\.(md|m?js|cjs|json|ps1|py|ya?ml|txt|html|css|sh)$/.test(name))) {
    const text = read(file);
    for (const pattern of personal) { const hit = pattern.exec(text); if (hit) found.push(`${file}: ${hit[0]}`); }
  }
  assert.deepEqual(found, []);
});

// DSH leaves out a plugin whose range does not fit, and an update of DSH comes by itself. When 0.4 came,
// "<0.4.0" would have switched off all three, though only one small part had to change.
test('no plugin shuts itself out of a newer DSH', () => {
  for (const manifest of ['artifact-panes/package.json', 'dsh-browser-bridge/plugin/package.json', 'dsh-computer-use/package.json']) {
    const { engines, peerDependencies } = JSON.parse(read(manifest));
    for (const range of [engines?.dsh, ...Object.entries(peerDependencies).filter(([name]) => name.startsWith('@deepseek-ai/dsh')).map(([, range]) => range)].filter(Boolean)) assert.match(range, /^>=[\w.-]+$/, manifest);
  }
});
