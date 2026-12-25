// One artifact on the screen, the same for a tab of its own and for the Artifacts page: reads
// the file, follows its changes, and does what the page asks for. How a page takes its place is
// in seat.js, what runs inside it in keeper.js.

const POLL_MS = 5000;
const NOTICE_MS = 6000;
const GONE_AFTER = 2;     // a file is missing for a moment while it is being written

// "../a/b.html" beside "x/y/z.html" is "x/a/b.html". Null when it names no file there, like the
// "/pricing" of a drawn website.
export function beside(path, href) {
  let to = href.replace(/[?#].*$/, '');
  try { to = decodeURIComponent(to); } catch { /* a bare percent sign */ }
  if (/^file:\/\/\//i.test(to)) return to.replace(/^file:\/\/\/(?=[A-Za-z]:)/i, '').replace(/^file:\/\//i, '');
  if (/^[A-Za-z]:[\\/]/.test(to)) return to;
  if (!/\.\w+$/.test(to) || /^([a-z][a-z0-9+.-]*:|\/)/i.test(to)) return null;
  const parts = path.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const part of to.replace(/\\/g, '/').split('/')) {
    if (part === '..') { if (!parts.length) return null; parts.pop(); } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

// Errors are words of the page: only their form is sure after this.
export function cleanProblems(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).filter((one) => one && typeof one === 'object').map(({ kind, text, where, times }) => ({
    kind: ['script', 'file', 'blocked', 'console'].includes(kind) ? kind : 'script',
    text: String(text ?? '').slice(0, 300), where: String(where ?? '').slice(0, 200), times: Number(times) || 1,
  }));
}
const nameOf = (problem) => `${problem.kind}|${problem.text}|${problem.where}`;
export function problemLine(one, word) {
  const text = one.kind === 'blocked' ? word('problem.blocked', { what: one.text }) : one.kind === 'file' ? word('problem.file', { what: one.text }) : one.text;
  const line = one.kind === 'script' && /^line (\d+)$/.exec(one.where);
  return [text, line ? word('problem.line', { n: line[1] }) : '', one.times > 1 ? `×${one.times}` : ''].filter(Boolean).join(' · ');
}

export function createArtifactPage(React, { word, policy, toBlob, fingerprint, answers, openAddress }) {
  const h = React.createElement;

  // The file and its changes. `read` tells the file; another `read` is another file.
  function useFile(read) {
    const [doc, setDoc] = React.useState(null);     // { bytes, keep }: keep says what a new version takes over
    const [error, setError] = React.useState('');
    const [gone, setGone] = React.useState(false);
    const onScreen = React.useRef('');              // fingerprint of the bytes that are shown
    const run = React.useRef(0);
    const show = React.useCallback((bytes, keep) => {
      onScreen.current = fingerprint(bytes);
      setError(''); setGone(false); setDoc({ bytes, keep });
    }, []);
    const load = React.useCallback((keep) => {
      const own = run.current += 1;
      const failed = (why) => { if (own === run.current) { onScreen.current = ''; setDoc(null); setError(String(why || 'read failed')); } };
      return read().then((result) => {
        if (own !== run.current) return;
        if (!result || result.ok === false) failed(result && result.error && (result.error.message || result.error));
        else show(result.value.data, keep);
      }, (why) => failed(why && why.message));
    }, [read, show]);
    React.useEffect(() => {
      onScreen.current = ''; setDoc(null); setError(''); setGone(false);
      load('nothing');
      let misses = 0;
      const own = new AbortController();
      const timer = setInterval(() => {
        if (document.hidden) return;
        read(own.signal).then((result) => {
          if (own.signal.aborted) return;
          if (!result || result.ok === false) { misses += 1; if (misses >= GONE_AFTER) setGone(true); return; }
          misses = 0; setGone(false);
          if (fingerprint(result.value.data) !== onScreen.current) show(result.value.data, 'all');
        }).catch(() => {});
      }, POLL_MS);
      return () => { run.current += 1; own.abort(); clearInterval(timer); };
    }, [read, load, show]);
    return { doc, error, gone, load, show };
  }

  function Problems({ problems, onTell, onClose }) {
    const [open, setOpen] = React.useState(false);
    return h('div', { className: 'dap-problems', role: 'status' },
      h('div', { className: 'dap-problems-row' },
        h('button', { type: 'button', className: 'dap-problems-head', 'aria-expanded': open, onClick: () => setOpen((one) => !one) }, word('page.problems', { n: problems.length }), ' ', open ? '▴' : '▾'),
        onTell ? h('button', { type: 'button', className: 'dsh-ann-text-btn', onClick: onTell }, word('page.tell')) : null,
        h('button', { type: 'button', className: 'dsh-ann-text-btn', title: word('annotation.close'), 'aria-label': word('annotation.close'), onClick: onClose }, '✕'),
      ),
      open ? h('ul', null, problems.map((one, i) => h('li', { key: i }, problemLine(one, word)))) : null,
    );
  }

  // linkBase: the path that links of the page start from, if it is not `path`.
  // control.current: { reload(), show(bytes) } for the header and for the tools of the agent.
  // onFrame(frame): this frame is the page now, null when none is. onTell(problems): the user
  // wants the agent to know.
  return function ArtifactPage({ read, path, linkBase, title, sessionId, addressOf, control, onBytes, onFrame, onTell }) {
    const box = React.useRef(null);
    const seat = React.useRef(null);
    const { doc, error, gone, load, show } = useFile(read);
    const [notice, setNotice] = React.useState('');
    const [problems, setProblems] = React.useState([]);
    const told = React.useRef(null);  // frame -> its problems: a new page may tell them before it is shown
    if (!told.current) told.current = new WeakMap();
    const onTop = React.useRef(null); // the frame that is shown
    const closed = React.useRef(new Set()); // problems the user has seen and closed, until the next version
    const showProblems = (list) => setProblems((list || []).filter((one) => !closed.current.has(nameOf(one))));
    const closeProblems = () => { for (const one of problems) closed.current.add(nameOf(one)); setProblems([]); };
    const now = React.useRef(null);
    now.current = { path, linkBase, title, sessionId, addressOf, onFrame };

    if (control) control.current = { reload: () => load('place'), show: (bytes) => show(bytes, 'all') };
    React.useEffect(() => { if (doc && onBytes) onBytes(doc.bytes); }, [doc, onBytes]);
    React.useEffect(() => {
      if (!notice) return undefined;
      const timer = setTimeout(() => setNotice(''), NOTICE_MS);
      return () => clearTimeout(timer);
    }, [notice]);

    const press = React.useRef(null);
    if (!press.current) press.current = createPress();
    const follow = (href) => {
      if (!press.current.may('open')) return;
      if (/^(https?:)?\/\//i.test(href)) {
        const address = href.startsWith('//') ? `https:${href}` : href;
        window.open(address, '_blank', 'noopener,noreferrer');
        setNotice(word('page.opened', { address: address.slice(0, 160) }));
        return;
      }
      const to = beside(now.current.linkBase || now.current.path || '', href);
      const where = to && now.current.addressOf && now.current.addressOf(to);
      if (where) openAddress(where); else setNotice(word('page.noWay', { address: href.slice(0, 160) }));
    };

    React.useEffect(() => {
      const own = seat.current = createSeat(box.current, {
        policy,
        look: (frame) => {
          frame.title = now.current.title || '';
          frame.setAttribute('data-dsh-annotation-frame', 'artifact');
          frame.setAttribute('data-dsh-annotation-path', now.current.path || '');
        },
        told: (data, frame) => {
          if (data.type === 'dsh-page-press') press.current.told(data);
          if (data.type === 'dsh-page-open') follow(String(data.href || ''));
          if (data.type === 'dsh-page-problems') { told.current.set(frame, cleanProblems(data.problems)); if (frame === onTop.current) showProblems(told.current.get(frame)); }
        },
        hear: (data, frame) => answers({ data, frame, byUser: press.current.soon, byAgent: () => press.current.byAgent, sessionId: now.current.sessionId, path: now.current.path, title: now.current.title, say: setNotice }),
        shown: (frame) => {
          if (frame !== onTop.current) closed.current.clear();
          onTop.current = frame;
          showProblems(frame && told.current.get(frame));
          now.current.onFrame?.(frame);
          // For the numbers of annotations, which are drawn into the page.
          frame?.dispatchEvent(new CustomEvent('dsh-artifact-shown', { bubbles: true }));
        },
        left: (again) => setNotice(word(again ? 'page.leftAgain' : 'page.left')),
        mixed: () => setNotice(word('page.mixed')),
      });
      return () => { own.close(); seat.current = null; };
    }, []);
    React.useEffect(() => { seat.current?.lookAgain(); }, [path, title]);
    React.useEffect(() => {
      if (!doc) { seat.current?.empty(); return undefined; }
      const url = URL.createObjectURL(toBlob(doc.bytes, path));
      seat.current?.show(url, doc.keep);
      return () => URL.revokeObjectURL(url);
    }, [doc]);

    return h(React.Fragment, null,
      gone && doc ? h('div', { className: 'dap-line' }, word('page.gone')) : null,
      problems.length ? h(Problems, { problems, onClose: closeProblems, onTell: sessionId ? () => { onTell(problems); closeProblems(); } : null }) : null,
      error ? h('div', { className: 'dap-empty' }, h('div', null, word('page.unreadable')), h('div', { className: 'dap-empty-more' }, `${path || ''} · ${error}`)) : null,
      !error && !doc ? h('div', { className: 'dap-empty' }, word('page.loading')) : null,
      h('div', { ref: box, className: 'dap-frames', hidden: !doc }),
      // Over the page, not above it: a line that comes and goes would push the page around.
      notice ? h('div', { className: 'dap-notice', role: 'status' }, notice) : null,
    );
  };
}
