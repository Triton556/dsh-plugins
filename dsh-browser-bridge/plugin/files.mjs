// Files between a page and the working folder of an agent.

import { constants, copyFile, open, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BridgeFailure } from './broker.mjs';

// macOS asks the user before a program reads the download folder, and holds every call that
// opens a file there until they have answered. Such a call cannot be taken back.
const REACH_MS = 5000;

// Files leave the computer through a web page, so only the working folder counts.
export async function workspaceFiles(files, cwd) {
  if (!Array.isArray(files) || !files.length) throw new BridgeFailure({ code: 'INVALID_ARGUMENT', message: 'files is empty', next: 'Pass paths inside the working folder.' });
  if (!cwd || !path.isAbsolute(cwd)) throw new BridgeFailure({ code: 'CALLER_UNKNOWN', message: 'the session has no working folder' });
  const root = await realpath(cwd);
  return Promise.all(files.map(async (file) => {
    let full;
    try { full = await realpath(path.resolve(root, String(file))); }
    catch { throw new BridgeFailure({ code: 'FILE_NOT_FOUND', message: `there is no file ${file}`, next: 'Check the path; it starts at the working folder.' }); }
    const inside = path.relative(root, full);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !(await stat(full)).isFile()) {
      throw new BridgeFailure({ code: 'FILE_OUTSIDE_WORKSPACE', message: `${file} is not a file in the working folder`, next: 'Copy the file into the working folder, if the user agrees that it is uploaded.' });
    }
    return full;
  }));
}

// Files that a page gives go where the agent works. Nothing there is written over.
export const createFileKeeper = ({ reachMs = REACH_MS, openFile = open } = {}) => {
  const held = new Set(); // questions the system has not answered yet

  async function look(file) { const handle = await openFile(file, 'r'); await handle.close(); }

  async function reach(file) {
    const asked = look(file);
    held.add(asked);
    asked.catch(() => {}).then(() => held.delete(asked));
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('no answer'), { code: 'HELD' })), reachMs); });
    try { await Promise.race([asked, late]); }
    catch (error) {
      if (!['HELD', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      throw new BridgeFailure({ code: 'FILE_UNREACHABLE', message: `the file was downloaded to ${file}, but the system does not let DeepSeek Harness read it there`, data: { settled: true, clicked: true } });
    } finally { clearTimeout(timer); }
  }

  return {
    async check(name, exec, op) {
      // Each further try would hold one more thread of DSH, which has four for all its files.
      if (op === 'download' && held.size) throw new BridgeFailure({ code: 'FILE_UNREACHABLE', message: 'the system still holds DeepSeek Harness back from the download folder' });
      const cwd = exec.agent.session.header?.cwd;
      if (!cwd || !path.isAbsolute(cwd)) throw new BridgeFailure({ code: 'CALLER_UNKNOWN', message: 'the session has no working folder' });
      const root = await realpath(cwd); const full = path.resolve(root, String(name));
      const outside = () => new BridgeFailure({ code: 'FILE_OUTSIDE_WORKSPACE', message: `${name} is not a place in the working folder` });
      const inside = (file) => { const way = path.relative(root, file); return way && !way.startsWith('..') && !path.isAbsolute(way); };
      if (!inside(full)) throw outside();
      let folder;
      try { folder = await realpath(path.dirname(full)); } catch { throw new BridgeFailure({ code: 'FILE_NOT_FOUND', message: `there is no folder for ${name}` }); }
      if (folder !== root && !inside(folder)) throw outside();
      if (await stat(full).then(() => true, () => false)) throw new BridgeFailure({ code: 'FILE_EXISTS', message: `${name} exists already` });
      return { full, name: path.relative(root, full).split(path.sep).join('/') };
    },
    async copy({ full, name }, from) { await reach(from); await copyFile(from, full, constants.COPYFILE_EXCL); return { path: full, name }; },
    async write({ full, name }, content) { const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'base64'); await writeFile(full, bytes, { flag: 'wx' }); return { path: full, name, size: bytes.length }; },
  };
};
export const keepFile = createFileKeeper();
