// Starts a private Chrome for tests: temporary profile, no debugging port
// (--remote-debugging-pipe), the given extension loaded through CDP. The owner's
// profile and running browser are never touched; close() removes the profile.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ATTACH_MS = 5000;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Chrome leaves helper processes behind when its main process is killed, and they
// keep the profile folder locked. Windows gives the number of a dead process to a new one,
// and "taskkill /T" goes by that number alone: it once ended a program of the user that had
// nothing to do with the test. So a child counts only when it is younger than its parent.
function killTree(pid) {
  if (process.platform !== 'win32') { try { process.kill(pid, 'SIGKILL'); } catch {} return; }
  spawnSync('powershell', ['-NoProfile', '-Command', `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CreationDate; $next = @($all | Where-Object { $_.ProcessId -eq ${Number(pid)} }); $mine = @(); while ($next.Count) { $mine += $next; $next = @(foreach ($p in $next) { $all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.ProcessId -ne $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } }) }; $mine | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: 'ignore', windowsHide: true });
}

export function findChrome() {
  const local = process.env.LOCALAPPDATA || '';
  return [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    local && path.join(local, 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].filter(Boolean).find((file) => fs.existsSync(file)) || null;
}

// `pipe`: an address of its own for the bridge of this Chrome, so that several can be
// tested side by side.
export async function startChrome({ extensionDir, nativeHost, visible = false, args = [], profile, pipe } = {}) {
  const exe = findChrome();
  if (!exe) throw new Error('Chrome not found; set CHROME_PATH');
  const userDataDir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-test-'));
  // Outside Windows a private profile has its own list of native hosts.
  if (nativeHost && process.platform !== 'win32') {
    const folder = path.join(userDataDir, 'NativeMessagingHosts');
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(nativeHost, path.join(folder, path.basename(nativeHost)));
  }
  // What Chrome itself has to say, for a computer on which the tests fail: CHROME_LOG=file
  const trouble = process.env.CHROME_LOG ? fs.openSync(process.env.CHROME_LOG, 'a') : 'ignore';
  const child = spawn(exe, [
    ...(process.env.CHROME_LOG ? ['--enable-logging=stderr'] : []),
    ...(visible ? ['--window-size=1100,800'] : ['--headless=new', '--disable-gpu']),
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--disable-default-apps', '--disable-search-engine-choice-screen',
    `--user-data-dir=${userDataDir}`, ...args, 'about:blank',
  ], { stdio: ['ignore', 'ignore', trouble, 'pipe', 'pipe'], windowsHide: !visible, env: { ...process.env, ...(pipe ? { DSH_BRIDGE_TEST_PIPE: pipe } : {}) } });
  let exited = false;
  child.once('close', () => { exited = true; });

  let nextId = 0;
  let rx = '';
  const pending = new Map();
  const listeners = new Set();
  child.stdio[3].on('error', () => {});
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', (chunk) => {
    rx += chunk;
    let end;
    while ((end = rx.indexOf('\0')) >= 0) {
      const message = JSON.parse(rx.slice(0, end));
      rx = rx.slice(end + 1);
      const waiter = message.id !== undefined ? pending.get(message.id) : null;
      if (!waiter) { for (const listener of listeners) listener(message); continue; }
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
      else waiter.resolve(message.result);
    }
  });

  function cdp(method, params = {}, sessionId, timeoutMs = 40000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method} ${String(params.expression || '').replace(/\s+/g, ' ').slice(0, 160)}`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      child.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  }

  async function evaluate(sessionId, expression, timeoutMs) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId, timeoutMs);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }

  async function targets(filter) {
    return (await cdp('Target.getTargets')).targetInfos.filter(filter);
  }

  async function waitTarget(filter, what, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const [hit] = await targets(filter);
      if (hit) return hit;
      await sleep(100);
    }
    throw new Error('no ' + what);
  }

  // On a busy Mac Chrome answered "Not allowed" for a page that had only just come, so it is
  // asked for some seconds. The message names the page, for a computer whose owner forbids it.
  async function attach(targetId) {
    for (const until = Date.now() + ATTACH_MS; ; await sleep(200)) {
      try { return (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId; }
      catch (error) {
        if (!/Not allowed/.test(error.message)) throw error;
        if (Date.now() > until) { const [info] = await targets((one) => one.targetId === targetId); throw new Error(`${error.message}, for ${ATTACH_MS / 1000} s: ${info ? `${info.type} ${info.url}` : 'the target is gone'}. Does chrome://policy limit the developer tools here?`); }
      }
    }
  }

  const sessions = new Map();
  async function session(targetId) {
    if (!sessions.has(targetId)) sessions.set(targetId, await attach(targetId));
    return sessions.get(targetId);
  }

  // Reads the page from outside the bridge, so a check never depends on the code
  // it is checking.
  async function pageEval(urlPart, expression, timeoutMs) {
    const target = await waitTarget((info) => (info.type === 'page' || info.type === 'iframe') && info.url.includes(urlPart), 'page ' + urlPart, 3000);
    return evaluate(await session(target.targetId), expression, timeoutMs);
  }

  async function loadExtension(dir) {
    const { id } = await cdp('Extensions.loadUnpacked', { path: dir });
    return id;
  }

  // The switch on chrome://extensions. A user has it on; without it Chrome turns an
  // unpacked extension off as soon as it reloads.
  async function developerMode() {
    const { targetId } = await cdp('Target.createTarget', { url: 'chrome://extensions' });
    const page = await session(targetId);
    for (let i = 0; i < 50 && !(await evaluate(page, 'Boolean(globalThis.chrome && chrome.developerPrivate)')); i += 1) await sleep(100);
    await evaluate(page, 'new Promise((done) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, () => done(true)))');
    await cdp('Target.closeTarget', { targetId });
  }

  async function workerEval(extensionId, expression, timeoutMs) {
    const target = await waitTarget((info) => info.type === 'service_worker' && info.url.includes(extensionId), 'extension service worker');
    return evaluate(await session(target.targetId), expression, timeoutMs);
  }

  // Stops the service worker of an extension, as Chrome does it whenever it likes.
  let stopper = null; // the page that can tell Chrome to; making it takes longer than stopping
  async function stopWorker(extensionId) {
    stopper ??= (async () => {
      const { targetId } = await cdp('Target.createTarget', { url: `chrome-extension://${extensionId}/options.html`, background: true });
      const page = await session(targetId);
      await cdp('ServiceWorker.enable', {}, page);
      return page;
    })();
    await cdp('ServiceWorker.stopAllWorkers', {}, await stopper);
  }

  // Ends the process in which all parts of an extension run.
  async function crashExtension(extensionId) {
    const { targetId } = await cdp('Target.createTarget', { url: `chrome-extension://${extensionId}/options.html`, background: true });
    await cdp('Page.crash', {}, await session(targetId), 1000).catch(() => {}); // nobody is left to answer
    stopper = null;
    await cdp('Target.closeTarget', { targetId }).catch(() => {});
  }

  async function close({ keepProfile = false } = {}) {
    if (!exited) {
      try { child.stdio[3].write(JSON.stringify({ id: ++nextId, method: 'Browser.close' }) + '\0'); } catch {}
      for (let i = 0; i < 40 && !exited; i++) await sleep(100);
      if (!exited) { killTree(child.pid); await sleep(700); }
    }
    for (let i = 0; i < 40 && !keepProfile && fs.existsSync(userDataDir); i++) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { await sleep(150); }
    }
    return { profileRemoved: !fs.existsSync(userDataDir) };
  }

  const version = (await cdp('Browser.getVersion')).product;
  const chrome = { version, cdp, evaluate, targets, waitTarget, attach, session, pageEval, workerEval, developerMode, stopWorker, crashExtension, loadExtension, close, profile: userDataDir, onEvent: (fn) => listeners.add(fn) };
  if (extensionDir) chrome.extensionId = await loadExtension(extensionDir);
  return chrome;
}
