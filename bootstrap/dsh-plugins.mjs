#!/usr/bin/env node
// Installs and updates these DSH plugins from the repository, on Windows and macOS.
//
//   node bootstrap/dsh-plugins.mjs install    first time on this computer
//   node bootstrap/dsh-plugins.mjs update     get the newest version and apply it
//   node bootstrap/dsh-plugins.mjs check      look only
//   node bootstrap/dsh-plugins.mjs rollback   back to the version before the last update
//
// Options: --dry-run, --home=<DSH_HOME>, --profile=<name>, --without=<plugin,plugin>,
//          --with=<plugin> (offer one again that was left out),
//          --take-over (let Chrome use this clone instead of another), --no-register
//
// The clone is the installation: DSH links the plugin folders and Chrome loads the
// extension from it. So an update is a new version of the files plus the steps that
// make the running parts notice. DSH and Chrome are never closed from here. The
// last lines always say whether everything is ready, or what is left and for whom.
// Exit code 0: nothing is left for the agent. 1: something is. 2: it stopped.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadedMarks } from './loaded-mark.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT), '..');
const STATE = path.join(ROOT, '.dsh-plugins-state.json');
const BRANCH = 'main';
const PLUGIN_FOLDERS = ['artifact-panes/', 'dsh-computer-use/', 'dsh-browser-bridge/plugin/'];
const CHROME_PARTS = /^dsh-browser-bridge\/(extension\/|host\/|plugin\/(pipe\.mjs|package\.json))/;
const UPDATE_SKILL = 'dsh-plugins-update';

const words = process.argv.slice(2);
const command = words.find((word) => !word.startsWith('--'));
const flag = (name) => words.includes(`--${name}`);
const value = (name) => words.find((word) => word.startsWith(`--${name}=`))?.slice(name.length + 3);
const dry = flag('dry-run');
const home = value('home') || process.env.DSH_HOME;
const profile = value('profile') || process.env.DSH_PROFILE || 'desktop';
const listed = (name) => (value(name) || '').split(',').filter(Boolean);

const todo = { agent: [], user: [] }; // what is left, and for whom
process.stdout.on('error', () => { /* whoever reads only the first lines must not stop the work */ });
const say = (text) => console.log(text);
const forAgent = (text) => { if (!todo.agent.includes(text)) todo.agent.push(text); };
const forUser = (text) => { if (!todo.user.includes(text)) todo.user.push(text); };

class Stop extends Error {}

// A sandboxed DSH shell may neither start git, nor write to the clone, nor talk to
// Chrome. Working around that would leave a half-done update.
const SANDBOXED = 'This shell runs in the DSH sandbox, which cannot do this.\nRun the same command again with sandbox_permissions "danger-full-access" and a justification such as "The user asked to update the DSH plugins". DSH then asks the user once.';
const DENIED = /EPERM|EACCES|permission denied|operation not permitted|access is denied|read-only file system|0xC0000022/i;

// Git also says "permission denied" about a missing SSH key or a file in use. It is
// the sandbox only when this process may not write into the clone either.
function mayWriteToClone() {
  const inside = path.join(ROOT, '.git');
  const probe = path.join(fs.statSync(inside).isDirectory() ? inside : ROOT, `dsh-plugins-probe-${process.pid}`);
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe); return true; } catch { return false; }
}

function run(file, args, { quiet = false } = {}) {
  const result = spawnSync(file, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
  if (result.error && DENIED.test(result.error.code)) throw new Stop(SANDBOXED);
  if (result.error) throw new Stop(`${file} could not be started: ${result.error.message}`);
  const errors = result.stderr.trim();
  if (result.status !== 0 && DENIED.test(errors) && !mayWriteToClone()) throw new Stop(`${SANDBOXED}\n(${errors.split('\n')[0]})`);
  if (result.status !== 0 && !quiet) throw new Stop(`${file} ${args.join(' ')} failed:\n${errors || result.stdout.trim()}`);
  return { ok: result.status === 0, text: result.stdout.trim(), errors };
}
const git = (...args) => run('git', args).text;
const commits = (range, format = '%h %s', ...more) => git('log', `--format=${format}`, range, ...more).split('\n').map((line) => `  ${line}`).join('\n');

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const state = readJson(STATE) || {};
function remember(changes) {
  Object.assign(state, changes);
  if (!dry) fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');
}
const hash = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex');
const short = (commit) => commit.slice(0, 7);
const quoted = (file) => `"${file}"`;

// --- the version of the files -----------------------------------------------

function assertClean(what) {
  const changed = git('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean);
  if (changed.length) {
    throw new Stop(`${what} stopped: these files were changed on this computer, and nothing was overwritten:\n${changed.map((line) => `  ${line}`).join('\n')}\nAsk the user what to do with them. "git stash" puts them aside and "git stash pop" brings them back.`);
  }
}

function assertBranch(what) {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== BRANCH) throw new Stop(`${what} stopped: the clone is on "${branch}", and updates follow "${BRANCH}". Ask the user before you switch.`);
}

const isAncestor = (older, newer) => run('git', ['merge-base', '--is-ancestor', older, newer], { quiet: true }).ok;

function update() {
  assertClean('The update');
  assertBranch('The update');
  const before = git('rev-parse', 'HEAD');
  const fetched = run('git', ['fetch', '--quiet', 'origin', BRANCH], { quiet: true });
  if (!fetched.ok) throw new Stop(`The update stopped: the newest version could not be fetched. The installed version stays as it is.\n${fetched.errors.split('\n').slice(0, 3).join('\n')}`);
  const target = git('rev-parse', 'FETCH_HEAD');
  if (target === before) { say(`Already the newest version (${short(before)}).`); return apply(state.applied || versionBefore()); }
  if (!isAncestor(before, target)) {
    throw new Stop(`The update stopped: this clone has its own commits, and nothing was overwritten:\n${commits(`${target}..${before}`)}\nAsk the user what to do with them.`);
  }
  say(`New version: ${short(before)} → ${short(target)}`);
  say(commits(`${before}..${target}`, '%s'));
  if (dry) { say('Dry run: nothing was changed.'); return 0; }
  git('merge', '--ff-only', '--quiet', target);
  remember({ previous: before, applied: state.applied || before });
  markDue(before, target);
  // Files that came by hand meanwhile were never applied either.
  return handOver(state.applied);
}

// The first files of this script came by hand, and version one, which knew no state, is
// still running: its host is registered. Git remembers where the pull started; without
// that it is the last version that still had the old host.
function versionBefore() {
  const manifest = path.join(ROOT, 'dsh-browser-bridge/host/com.dsh.browser.json');
  if (!/NativeHost\.exe/.test(readText(manifest))) return null;
  const [replaced] = git('log', '--diff-filter=D', '--format=%H', '--', 'dsh-browser-bridge/host/NativeHost.cs').split('\n').reverse();
  for (const start of ['ORIG_HEAD', replaced && `${replaced}^`]) {
    const found = start && run('git', ['rev-parse', '--verify', '--quiet', `${start}^{commit}`], { quiet: true });
    const old = found && found.ok && isAncestor(found.text, 'HEAD') && !run('git', ['cat-file', '-e', `${found.text}:bootstrap/dsh-plugins.mjs`], { quiet: true }).ok;
    if (old) return found.text;
  }
  return null;
}

async function rollback() {
  assertClean('The rollback');
  assertBranch('The rollback');
  const before = git('rev-parse', 'HEAD');
  // Files that were brought by hand and never applied: the version in use is the last
  // applied one, and one step back leads there.
  const inUse = state.applied && state.applied !== before && isAncestor(state.applied, before);
  const previous = inUse ? state.applied : state.previous;
  if (!previous) throw new Stop('There is no earlier version to go back to: no update has run on this computer.');
  if (previous === before) throw new Stop(`This already is the version before the last update (${short(before)}).`);
  const own = commits(`${previous}..${before}`, '%h %s', '--not', `origin/${BRANCH}`).trim();
  if (own) throw new Stop(`The rollback stopped: it would drop these commits, which exist only on this computer:\n  ${own}\nAsk the user what to do with them.`);
  say(`Back: ${short(before)} → ${short(previous)}`);
  if (dry) { say('Dry run: nothing was changed.'); return 0; }
  const knowsThisScript = run('git', ['cat-file', '-e', `${previous}:bootstrap/dsh-plugins.mjs`], { quiet: true }).ok;
  git('reset', '--keep', previous);
  markDue(before, previous);
  if (knowsThisScript) return handOver(state.applied || before);
  remember({ applied: previous, restartSince: undefined, reloadDue: undefined });
  return backToVersionOne();
}

// Which running parts have older files now. Kept until DSH and Chrome really run the
// new ones, however often this script runs.
function markDue(from, to) {
  const files = git('diff', '--name-only', from, to).split('\n');
  remember({
    ...(files.some((file) => PLUGIN_FOLDERS.some((folder) => file.startsWith(folder))) ? { restartSince: Date.now() } : {}),
    ...(files.some((file) => CHROME_PARTS.test(file)) ? { reloadDue: Date.now() } : {}),
  });
}

// The version before this script existed had another host. Its registration is the
// same file, whose text was kept when the new host took over.
function backToVersionOne() {
  if (state.oldManifest) fs.writeFileSync(state.oldManifest.file, state.oldManifest.text);
  // The user may have written a skill of their own there meanwhile.
  for (const { file, text } of state.oldSkills || []) if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
  remember({ oldSkills: undefined });
  say('The files of the earlier version are back. It has no installer, so the rest is by hand.');
  forUser('Press Reload on DSH Browser Bridge in chrome://extensions.');
  forUser('Restart DeepSeek Harness.');
  return finish();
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
  const setup = await bridgeParts();
  const head = git('rev-parse', 'HEAD');
  const moved = from && from !== head;
  if (moved) say('The new version is in place. Nothing below undoes that.');
  if (dry) say('Would write the files Chrome needs, and the update skill.');
  else {
    keepOldManifest(setup.layout());
    if (register) registerHost(setup); else setup.prepare();
    installUpdateSkill();
    removeOldSkillCopies();
    remember({
      applied: head,
      // A rollback moves to an older version and keeps the way back as it is.
      ...(moved && isAncestor(from, head) ? { previous: from } : {}),
    });
    if (moved) markDue(from, head);
    if (state.reloadDue) await reloadExtension(setup);
  }
  return report();
}

function keepOldManifest({ manifest }) {
  if (state.oldManifest || !fs.existsSync(manifest)) return;
  const text = fs.readFileSync(manifest, 'utf8');
  if (/NativeHost\.exe/.test(text)) remember({ oldManifest: { file: manifest, text } });
}

function registerHost(setup) {
  const place = setup.layout();
  const now = setup.registeredManifest(place);
  // On a Mac Chrome has a copy of the manifest, so what counts is the host it names.
  const host = now && !sameFile(now, place.manifest) && readJson(now)?.path;
  const foreign = host && !sameFile(host, place.launcher) && fs.existsSync(host);
  if (foreign && !flag('take-over')) {
    setup.prepare();
    forUser(`Chrome already uses the bridge of another copy: ${path.dirname(path.dirname(host))}. Decide which copy to keep; to switch to this one, run install with --take-over.`);
    return;
  }
  if (flag('no-register')) setup.prepare(); else setup.register();
}

// Does Chrome run the extension files that are on disk? The version alone does not
// say it: a change without a new version number is a change too.
async function extensionIsReloaded({ createBroker }) {
  const broker = createBroker();
  try { return (await broker.versions()).extension.loadedAt > state.reloadDue; } catch { return false; } finally { broker.close(); }
}

// Tab ownership ends with a reload, so agents at work are not interrupted, nor is a user who
// is writing a comment on a page. When it is not known whether somebody works, the reload is
// left to the user as well.
async function nobodyWorks(bridge) {
  const held = await bridge.askAcrossVersions('overview');
  return Boolean(held?.ok) && !held.data.tabs.length && !held.data.userWrites;
}

async function reloadExtension(bridge) {
  if (await extensionIsReloaded(bridge) || !await nobodyWorks(bridge)) return;
  if (!(await bridge.askAcrossVersions('extension.reload'))?.ok) return;
  say('Chrome reloads the extension.');
  for (let i = 1; i <= 40 && !(await extensionIsReloaded(bridge)); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    // With two Chrome profiles the other one may have taken over, and needs it as well.
    if (i % 8 === 0 && await nobodyWorks(bridge)) await bridge.askAcrossVersions('extension.reload');
  }
}

async function checkReload(bridge) {
  if (!state.reloadDue) return;
  if (await extensionIsReloaded(bridge)) { remember({ reloadDue: undefined }); return; }
  if (!todo.user.some((text) => /press Reload/i.test(text))) forUser('When no agent works in Chrome, press Reload on DSH Browser Bridge in chrome://extensions, in every Chrome profile that has it: Chrome may still run its files from before the update.');
}

const bridgeVersion = () => readJson(path.join(ROOT, 'dsh-browser-bridge/plugin/package.json')).version;

// --- skills --------------------------------------------------------------------

// DSH reads the user's skills from <DSH_HOME>/skills. The installer of version 1 put
// its copies into <DSH_HOME>/.dsh/skills.
function installUpdateSkill() {
  if (!home) { forAgent('Run this again with --home=<DSH_HOME>: without it the update skill could not be installed.'); return; }
  const text = fs.readFileSync(path.join(ROOT, 'bootstrap/skills', UPDATE_SKILL, 'SKILL.md'), 'utf8').replaceAll('__CLONE__', ROOT.split(path.sep).join('/'));
  const file = path.join(home, 'skills', UPDATE_SKILL, 'SKILL.md');
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  say(`Skill ${UPDATE_SKILL} is installed.`);
}

// Earlier versions were copied by hand; the plugins bring their skills now, and a
// copy in the user's folder would win over the new text. Only a copy that nobody
// edited is removed.
const OLD_COPIES = { 'computer-use': 'bootstrap/skills/computer-use/SKILL.md' };

function removeOldSkillCopies() {
  if (!home) return;
  for (const [name, source, folder] of Object.entries(OLD_COPIES).flatMap((copy) => [[...copy, 'skills'], [...copy, '.dsh/skills']])) {
    const file = path.join(home, folder, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const mine = hash(text);
    const ours = run('git', ['log', '--format=%H', '--diff-filter=AM', '--', source], { quiet: true }).text.split('\n').filter(Boolean)
      .some((commit) => hash(run('git', ['show', `${commit}:${source}`], { quiet: true }).text) === mine);
    if (!ours) { forUser(`Skill "${name}" in ${path.dirname(path.dirname(file))} was edited by hand and may contradict the new plugin. Decide whether to keep it.`); continue; }
    remember({ oldSkills: [...(state.oldSkills || []).filter((copy) => copy.file !== file), { file, text }] }); // for a rollback
    fs.rmSync(file);
    if (!fs.readdirSync(path.dirname(file)).length) fs.rmdirSync(path.dirname(file));
    say(`The old copy of skill "${name}" is removed; the plugin brings its own.`);
  }
}

// --- the profile ------------------------------------------------------------------

function sameFile(one, two) {
  const real = (file) => { try { return fs.realpathSync.native(file); } catch { return path.resolve(file); } };
  const [a, b] = [real(one), real(two)];
  return process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase();
}

function wantedPlugins() {
  return fs.readFileSync(path.join(ROOT, 'bootstrap/profile/plugins.txt'), 'utf8').split(/\r?\n/)
    .map((text) => text.trim()).filter((text) => text && !text.startsWith('#'))
    .map((text) => { const [kind, target, system] = text.split(/\s+/); return { kind, target, system }; })
    .filter(({ system }) => !system || system === process.platform)
    .map((item) => {
      if (item.kind === 'local') return { ...item, folder: path.join(ROOT, item.target), name: readJson(path.join(ROOT, item.target, 'package.json')).name };
      const [, name, version] = /^(@?[^@]+)@(.+)$/.exec(item.target);
      return { ...item, name, version };
    });
}

const isOlder = (have, want) => {
  const [a, b] = [have, want].map((text) => text.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

let present = 0; // plugins of this repository in the profile

function checkPlugins() {
  if (!home) { forAgent('Run this again with --home=<DSH_HOME> to check the plugins.'); return; }
  const file = path.join(home, 'profiles', profile, 'package.json');
  const manifest = readJson(file);
  if (!manifest) { forAgent(`There is no DSH profile "${profile}" in ${home}. Pass --profile=<name> of the profile the user works in, usually desktop.`); return; }
  const installed = manifest.dependencies || {};
  // What the user left out is remembered for this profile only. A profile without
  // any of the plugins is a new one, or it was reset.
  const key = `${path.resolve(home)} | ${profile}`.toLowerCase();
  const known = state.profiles?.[key] || {};
  const wanted = wantedPlugins();
  const again = listed('with');
  const without = new Set([...(known.without || []), ...listed('without')].filter((name) => !again.includes(name)));
  const seen = new Set(wanted.some(({ name }) => installed[name]) ? (known.seen || []).filter((name) => !again.includes(name)) : []);
  for (const { kind, name, folder, version, target } of wanted) {
    const have = String(installed[name] || '');
    if (have) { seen.add(name); without.delete(name); }
    // Something the user removed or declined does not come back with an update.
    else if (without.has(name) || seen.has(name)) { say(`left out by the user: ${name} (--with=${name} offers it again)`); continue; }
    if (!have) forAgent(`Install ${name}: plugin_manager {"action": "install_bundle", "target": ${JSON.stringify(folder || target)}}\n   If the user does not want it, run this again with --without=${name}`);
    else if (kind === 'local') {
      present += 1;
      const link = /^(link|file):/.test(have) ? path.resolve(path.dirname(file), have.replace(/^(link|file):/, '')) : null;
      if (link && sameFile(link, folder)) say(`ok   ${name}`);
      else forUser(`${name} comes from another place (${have}). Decide which copy DSH should use.`);
    } else {
      const plain = /^[\^~]?(\d+\.\d+\.\d+)$/.exec(have);
      if (plain && isOlder(plain[1], version)) forAgent(`Update ${name} ${plain[1]} → ${version}: dsh plugin --profile ${profile} add ${target}`);
      else say(`ok   ${name} ${have}`); // newer, or the user's own source
    }
  }
  remember({ profiles: { ...state.profiles, [key]: { without: [...without], seen: [...seen] } } });
}

function checkRestart() {
  if (!state.restartSince || !present) return;
  // Another DSH that started later, such as a run without a window, says nothing
  // about one that is still running the old files.
  const marks = loadedMarks();
  const isNew = ({ startedAt }) => startedAt > state.restartSince;
  if (marks.some(isNew) && !marks.some((mark) => mark.alive && !isNew(mark))) { remember({ restartSince: undefined }); return; }
  forUser('Restart DeepSeek Harness when it suits you: it still runs the plugins from before the update.');
}

async function report() {
  say(`\nVersion ${short(git('rev-parse', 'HEAD'))}, browser bridge ${bridgeVersion()}`);
  checkPlugins();
  const bridge = await bridgeParts();
  for (const { ok, text, next, who } of await bridge.check()) { if (ok) say(`ok   ${text}`); else (who === 'agent' ? forAgent : forUser)(`${text}: ${next}`); }
  await checkReload(bridge);
  checkRestart();
  return finish();
}

function finish() {
  if (!todo.agent.length && !todo.user.length) { say('\nReady.'); return 0; }
  const list = (items) => items.map((text, i) => `${i + 1}. ${text}`).join('\n');
  if (todo.agent.length) say(`\nLeft for you, the agent:\n${list(todo.agent)}\nThen run: node ${quoted(SCRIPT)} check`);
  if (todo.user.length) say(`\nLeft for the user, tell them:\n${list(todo.user)}`);
  return todo.agent.length ? 1 : 0;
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
  apply: () => apply(value('from') && git('rev-parse', value('from'))),
};

try {
  if (!Object.hasOwn(COMMANDS, command || '')) {
    console.error('usage: node bootstrap/dsh-plugins.mjs install|update|check|rollback [--dry-run] [--home=<DSH_HOME>] [--profile=<name>] [--without=<plugin>] [--with=<plugin>]');
    process.exitCode = 2;
  } else process.exitCode = (await COMMANDS[command]()) || 0;
} catch (error) {
  const denied = !(error instanceof Stop) && DENIED.test(error.code);
  if (!(error instanceof Stop) && !denied) throw error;
  console.error(denied ? `${SANDBOXED}\n(${error.message})` : error.message);
  process.exitCode = 2;
}
