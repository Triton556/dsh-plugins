#!/usr/bin/env node
// Installs and updates these DSH plugins from the repository, on Windows and macOS.
//
//   node bootstrap/dsh-plugins.mjs install    first time on this computer
//   node bootstrap/dsh-plugins.mjs update     get the newest version and apply it
//   node bootstrap/dsh-plugins.mjs check      look only
//   node bootstrap/dsh-plugins.mjs rollback   back to the version before the last update
//
// Options: --dry-run, --home=<DSH_HOME>, --profile=<name>, --no-register
//
// The clone is the installation: DSH links the plugin folders and Chrome loads the
// extension from it. So an update is a new version of the files plus the steps that
// make the running parts notice. DSH and Chrome are never closed from here. The
// last lines always say whether everything is ready or what is left to do.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT), '..');
const STATE = path.join(ROOT, '.dsh-plugins-state.json');
const BRANCH = 'main';
const PLUGIN_FOLDERS = ['artifact-panes', 'dsh-computer-use', 'dsh-browser-bridge/plugin'];
const UPDATE_SKILL = 'dsh-plugins-update';

const words = process.argv.slice(2);
const command = words.find((word) => !word.startsWith('--'));
const flag = (name) => words.includes(`--${name}`);
const value = (name) => words.find((word) => word.startsWith(`--${name}=`))?.slice(name.length + 3);
const dry = flag('dry-run');
const home = value('home') || process.env.DSH_HOME;
const profile = value('profile') || process.env.DSH_PROFILE || 'desktop';

const todo = [];  // what a person or the agent still has to do
const say = (text) => console.log(text);
const next = (text) => { if (!todo.includes(text)) todo.push(text); };

class Stop extends Error {}

// A sandboxed DSH shell may neither start git, nor write to the clone, nor talk to
// Chrome. Working around that would leave a half-done update.
const SANDBOXED = 'Nothing was changed: this shell runs in the DSH sandbox, which cannot update plugins.\nRun the same command again with sandbox_permissions "danger-full-access" and a justification such as "The user asked to update the DSH plugins". DSH then asks the user once.';

function run(file, args, { quiet = false } = {}) {
  const result = spawnSync(file, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (result.error && ['EPERM', 'EACCES'].includes(result.error.code)) throw new Stop(SANDBOXED);
  if (result.error) throw new Stop(`${file} could not be started: ${result.error.message}`);
  if (result.status !== 0 && !quiet) throw new Stop(`${file} ${args.join(' ')} failed:\n${(result.stderr || result.stdout).trim()}`);
  return { ok: result.status === 0, text: result.stdout.trim() };
}
const git = (...args) => run('git', args).text;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const readState = () => readJson(STATE) || {};
const writeState = (state) => { if (!dry) fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n'); };
const hash = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const short = (commit) => commit.slice(0, 7);

// --- the version of the files -----------------------------------------------

function changedFiles() {
  return git('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean);
}

function assertClean(what) {
  const changed = changedFiles();
  if (changed.length) {
    throw new Stop(`${what} stopped: these files were changed on this computer, and nothing was overwritten:\n${changed.map((line) => `  ${line}`).join('\n')}\nCommit them or put them aside, then run it again.`);
  }
}

function update() {
  assertClean('The update');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== BRANCH) throw new Stop(`The update stopped: the clone is on "${branch}", updates follow "${BRANCH}". Switch with: git switch ${BRANCH}`);
  const before = git('rev-parse', 'HEAD');
  const fetched = run('git', ['fetch', '--quiet', 'origin', BRANCH], { quiet: true });
  if (!fetched.ok) throw new Stop('The update stopped: GitHub could not be reached. The installed version stays as it is.');
  const target = git('rev-parse', 'FETCH_HEAD');
  if (target === before) { say(`Already the newest version (${short(before)}).`); return apply(before); }
  if (!run('git', ['merge-base', '--is-ancestor', before, target], { quiet: true }).ok) {
    throw new Stop('The update stopped: this clone has commits that GitHub does not have. Push them or move them to a branch first.');
  }
  say(`New version: ${short(before)} → ${short(target)}`);
  say(git('log', '--format=  %s', `${before}..${target}`));
  if (dry) { say('Dry run: nothing was changed.'); return undefined; }
  git('merge', '--ff-only', '--quiet', target);
  writeState({ ...readState(), previous: before, current: target, updatedAt: new Date().toISOString() });
  return handOver(before);
}

function rollback() {
  assertClean('The rollback');
  const { previous } = readState();
  if (!previous) throw new Stop('There is no earlier version to go back to: no update has run on this computer.');
  const before = git('rev-parse', 'HEAD');
  if (previous === before) throw new Stop(`This already is the version before the last update (${short(before)}).`);
  say(`Back: ${short(before)} → ${short(previous)}`);
  if (dry) { say('Dry run: nothing was changed.'); return undefined; }
  git('reset', '--keep', previous);
  writeState({ ...readState(), current: previous, updatedAt: new Date().toISOString() });
  return handOver(before);
}

// The rest is done by the version that was just put in place, not by this one.
function handOver(before) {
  const result = spawnSync(process.execPath, [SCRIPT, 'apply', `--from=${before}`, ...words.filter((word) => word.startsWith('--'))], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  process.exit(result.status ?? 1);
}

// --- making the running parts notice -----------------------------------------

async function bridgeParts() {
  const [setup, broker] = await Promise.all([import('../dsh-browser-bridge/setup.mjs'), import('../dsh-browser-bridge/plugin/broker.mjs')]);
  return { ...setup, ...broker };
}

async function apply(from, { register = false } = {}) {
  const { prepare, register: registerHost } = await bridgeParts();
  if (dry) say('Would write the files Chrome needs, and the update skill.');
  else {
    if (register && !flag('no-register')) registerHost(); else prepare();
    installUpdateSkill();
    removeOldSkillCopies();
  }
  const head = git('rev-parse', 'HEAD');
  if (from && from !== head) {
    const files = git('diff', '--name-only', from, head).split('\n');
    if (files.some((file) => PLUGIN_FOLDERS.some((folder) => file.startsWith(folder + '/')))) next('Restart DeepSeek Harness: it loads plugins at start. (the user)');
    if (!dry && files.some((file) => file.startsWith('dsh-browser-bridge/'))) await reloadExtension();
  }
  return report();
}

// An extension from version 2 on reloads its own files. An older one needs the
// button once.
async function reloadExtension() {
  const { createBroker } = await bridgeParts();
  const broker = createBroker();
  try {
    await broker.request({ op: 'extension.reload' });
    say('Chrome reloads the extension.');
    for (let i = 0; i < 40; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try { if ((await broker.versions()).extension.version === bridgeVersion()) return; } catch { /* Chrome is starting the new host */ }
    }
  } catch { /* the check below names the next step */ } finally { broker.close(); }
}

const bridgeVersion = () => readJson(path.join(ROOT, 'dsh-browser-bridge/plugin/package.json')).version;

// --- skills --------------------------------------------------------------------

const skillsFolder = () => (home ? path.join(home, '.dsh', 'skills') : null);

function installUpdateSkill() {
  const folder = skillsFolder();
  if (!folder) { next('Run this inside a DSH session, or pass --home=<DSH_HOME>: the update skill was not installed.'); return; }
  const text = fs.readFileSync(path.join(ROOT, 'bootstrap/skills', UPDATE_SKILL, 'SKILL.md'), 'utf8').replaceAll('__CLONE__', ROOT.split(path.sep).join('/'));
  const file = path.join(folder, UPDATE_SKILL, 'SKILL.md');
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  say(`Skill ${UPDATE_SKILL} is installed.`);
}

// Earlier versions copied this skill by hand; the plugin brings its own now. Only a
// copy that nobody edited is removed.
const OLD_COPIES = { 'computer-use': 'bootstrap/skills/computer-use/SKILL.md' };

function removeOldSkillCopies() {
  const folder = skillsFolder();
  if (!folder) return;
  for (const [name, source] of Object.entries(OLD_COPIES)) {
    const file = path.join(folder, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const ours = run('git', ['log', '--format=%H', '--diff-filter=AM', '--', source], { quiet: true }).text.split('\n').filter(Boolean)
      .some((commit) => hash(run('git', ['show', `${commit}:${source}`], { quiet: true }).text) === hash(fs.readFileSync(file, 'utf8').trim()));
    if (!ours) { next(`Skill "${name}" in ${folder} was edited by hand and may contradict the new plugin. Compare it and decide. (the user)`); continue; }
    fs.rmSync(file);
    if (!fs.readdirSync(path.dirname(file)).length) fs.rmdirSync(path.dirname(file));
    say(`The old copy of skill "${name}" is removed; the plugin brings its own.`);
  }
}

// --- the profile ------------------------------------------------------------------

function wantedBundles() {
  return fs.readFileSync(path.join(ROOT, 'bootstrap/profile/plugins.txt'), 'utf8').split(/\r?\n/)
    .map((text) => text.trim()).filter((text) => text && !text.startsWith('#'))
    .map((text) => { const [kind, target, system] = text.split(/\s+/); return { kind, target, system }; })
    .filter(({ system }) => !system || system === process.platform);
}

function checkBundles() {
  if (!home) { next('Run this inside a DSH session, or pass --home=<DSH_HOME>, to check the plugins.'); return; }
  const file = path.join(home, 'profiles', profile, 'package.json');
  const manifest = readJson(file);
  if (!manifest) { next(`There is no DSH profile "${profile}" in ${home}. Start DeepSeek Harness once, or pass --profile=<name>.`); return; }
  const installed = manifest.dependencies || {};
  for (const { kind, target } of wantedBundles()) {
    if (kind === 'local') {
      const folder = path.join(ROOT, target);
      const { name } = readJson(path.join(folder, 'package.json'));
      const link = String(installed[name] || '').replace(/^(link|file):/, '');
      if (link && path.resolve(path.dirname(file), link) === path.resolve(folder)) say(`ok   ${name}`);
      else if (link) next(`${name} is linked to another folder (${link}). Decide which copy to use. (the user)`);
      else next(`Install ${name}: plugin_manager {"action": "install_bundle", "target": ${JSON.stringify(folder)}} (the agent)`);
    } else if (kind === 'npm') {
      const [, name, version] = /^(@?[^@]+)@(.+)$/.exec(target);
      const have = String(installed[name] || '').replace(/^[\^~]/, '');
      if (have === version) say(`ok   ${name} ${version}`);
      else if (have) next(`Update ${name} ${have} → ${version}: dsh plugin --profile ${profile} add ${target} (the agent)`);
      else next(`Install ${name}: plugin_manager {"action": "install_bundle", "target": ${JSON.stringify(target)}} (the agent)`);
    } else if (!(manifest.dsh?.profile?.bundles || []).includes(target)) {
      next(`Switch on ${target}: plugin_manager {"action": "set_bundle", "target": ${JSON.stringify(target)}, "enabled": true} (the agent)`);
    }
  }
}

async function report() {
  say(`\nVersion ${short(git('rev-parse', 'HEAD'))}, browser bridge ${bridgeVersion()}`);
  checkBundles();
  const { check } = await bridgeParts();
  for (const { ok, text, next: step } of await check()) { if (ok) say(`ok   ${text}`); else next(`${text}. ${step}`); }
  if (!todo.length) { say('\nReady.'); return 0; }
  say(`\nLeft to do:\n${todo.map((text, i) => `${i + 1}. ${text}`).join('\n')}`);
  return 1;
}

// --- commands -----------------------------------------------------------------------

const COMMANDS = {
  install() {
    if (Number(process.versions.node.split('.')[0]) < 20) throw new Stop(`Node ${process.version} is too old; version 20 or newer is needed.`);
    return apply(null, { register: true });
  },
  update,
  rollback,
  check: report,
  apply: () => apply(value('from')),
};

try {
  if (!Object.hasOwn(COMMANDS, command || '')) {
    console.error('usage: node bootstrap/dsh-plugins.mjs install|update|check|rollback [--dry-run] [--home=<DSH_HOME>] [--profile=<name>]');
    process.exitCode = 2;
  } else process.exitCode = (await COMMANDS[command]()) || 0;
} catch (error) {
  if (!(error instanceof Stop) && !['EPERM', 'EACCES'].includes(error.code)) throw error;
  console.error(error instanceof Stop ? error.message : SANDBOXED);
  process.exitCode = 2;
}
