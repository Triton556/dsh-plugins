// How DSH names and reads the files of a chat. Its rule changed: up to 0.3 a path could be relative to
// the folder of the chat, since 0.4 it is the whole path, in an object. Nobody else in the panel has
// to know which DSH this is.

const isAbsolute = (path) => /^(?:[A-Za-z]:)?[\\/]/.test(path);
const slashes = (path) => String(path).replace(/\\/g, '/');

// The path below a folder, or null. Windows does not tell capitals from small letters.
export function pathBelow(root, path) {
  if (!root) return null;
  const folder = slashes(root).replace(/\/+$/, '') + '/';
  const head = slashes(path).slice(0, folder.length);
  const same = /^[A-Za-z]:\//.test(folder) || folder.startsWith('//') ? head.toLowerCase() === folder.toLowerCase() : head === folder;
  return same ? slashes(path).slice(folder.length) : null;
}

// `readBytes`: the remote function of DSH. `rootOf(sessionId, signal)`: the folder of a chat, or ''.
export function createSessionFiles({ readBytes, rootOf }) {
  const roots = new Map();
  let whole = null; // true: DSH wants whole paths. null: not known before the first answer.

  async function root(sessionId, signal) {
    if (!roots.get(sessionId)) roots.set(sessionId, await rootOf(sessionId, signal));
    return roots.get(sessionId);
  }
  const join = (folder, path) => (isAbsolute(path) ? path : `${slashes(folder).replace(/\/+$/, '')}/${path.replace(/^(?:\.\/)+/, '')}`);
  // DSH checks what it is called with before anything else, so this says only which rule it has.
  const misread = (answer) => answer?.ok === false && answer.error?.code === 'gateway/input-invalid';

  return {
    // Whether a path has to be taken apart first: only the folder of the chat tells.
    isAbsolute,
    root,
    async read({ sessionId, path }, signal) {
      const older = () => readBytes(sessionId, path, {}, signal);
      if (whole === false) return older();
      const folder = isAbsolute(path) ? '' : await root(sessionId, signal);
      if (!folder && !isAbsolute(path)) return whole ? { ok: false, error: { message: 'DSH does not tell the folder of this chat' } } : older();
      const answer = await readBytes(sessionId, { path: join(folder, path) }, {}, signal);
      if (whole || !misread(answer)) { whole = true; return answer; }
      const old = await older();
      if (!misread(old)) whole = false;
      return old;
    },
    // As DSH itself names the file, so that a page has one tab, whoever opens it.
    named(sessionId, path) {
      const folder = roots.get(sessionId);
      return whole && folder ? join(folder, slashes(path)) : path;
    },
    // As the agent and the list name it: below the folder of the chat, if it is there.
    short(sessionId, path) {
      return isAbsolute(path) ? pathBelow(roots.get(sessionId), path) ?? path : path;
    },
  };
}
