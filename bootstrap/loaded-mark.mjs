// Which DSH processes run the plugins of this clone, and since when.
//
// A plugin calls noteLoaded() when DSH loads it and has a window; a run without one
// ends by itself and needs no restart. The installer compares the start of these
// processes with its last change to know whether DSH still runs the files from before
// an update. One small file per process, so they never collide.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.dsh-plugins-loaded');

// After a restart of the computer another program may have the same number.
function isAlive(pid, startedAt) {
  if (!(startedAt > Date.now() - os.uptime() * 1000 - 5000)) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function loadedMarks(folder = FOLDER) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { /* no plugin has been loaded yet */ }
  return names.flatMap((name) => {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1]);
    try {
      const { startedAt } = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      return pid ? [{ pid, startedAt, alive: isAlive(pid, startedAt) }] : [];
    } catch { return []; }
  });
}

export function noteLoaded(folder = FOLDER) {
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (const { pid, alive } of loadedMarks(folder)) if (!alive) fs.rmSync(path.join(folder, `${pid}.json`), { force: true });
    const mine = path.join(folder, `${process.pid}.json`);
    if (!fs.existsSync(mine)) process.once('exit', () => { try { fs.rmSync(mine, { force: true }); } catch { /* swept later */ } });
    fs.writeFileSync(mine, JSON.stringify({ startedAt: Math.round(Date.now() - process.uptime() * 1000) }) + '\n');
  } catch { /* a read-only clone: the installer then keeps asking for the restart */ }
}
