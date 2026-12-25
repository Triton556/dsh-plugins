// Runs inside every artifact, before the scripts of the page. The panel cannot look into the
// page (it has an origin of its own), so this part tells what the panel needs to know: that the
// page is still there, what went wrong in it, which link was pressed, and where the user was
// when the file changes under them.
//
// Everything it sends is only a message; the panel decides what comes of it.

const MAX_PROBLEMS = 20;
const TELL_MS = 250;      // errors come in bursts
const TYPING_MS = 1500;   // younger than this, and the user is in the middle of a word
const TRIES_MS = [0, 60, 200, 500, 1200]; // pages build parts of themselves after loading
const SHOWN_AT = 3;       // after this try the page may be shown, found or not

export function installKeeper(win, { lines = 0 } = {}) {
  const doc = win.document;
  const panel = win.parent;
  const tell = (type, more) => panel.postMessage({ type, ...more }, '*');
  const clip = (value, size = 300) => String(value).replace(/\s+/g, ' ').trim().slice(0, size);

  // --- what went wrong ---

  const problems = [];
  let telling = 0;
  function note(kind, text, where = '') {
    const one = { kind, text: clip(text), where: clip(where, 200) };
    const same = problems.find((other) => other.kind === one.kind && other.text === one.text && other.where === one.where);
    if (same) same.times += 1;
    else if (problems.length < MAX_PROBLEMS) problems.push({ ...one, times: 1 });
    if (!telling) telling = win.setTimeout(() => { telling = 0; tell('dsh-page-problems', { problems }); }, TELL_MS);
  }
  win.addEventListener('error', (event) => {
    const element = event.target;
    if (element && element !== win && element.tagName) {
      const address = element.getAttribute('src') || element.getAttribute('href') || '';
      // What the network ban stops is told by the ban itself.
      if (!/^(https?:)?\/\//i.test(address)) note('file', address.slice(0, 200), element.tagName.toLowerCase());
      return;
    }
    note('script', event.message, event.lineno > lines ? `line ${event.lineno - lines}` : '');
  }, true);
  win.addEventListener('unhandledrejection', ({ reason }) => note('script', (reason && reason.message) || reason));
  doc.addEventListener('securitypolicyviolation', (event) => note('blocked', event.blockedURI, event.effectiveDirective));
  const log = win.console.error;
  win.console.error = function error(...values) {
    try { note('console', values.map((value) => (value && value.message) || (typeof value === 'object' ? JSON.stringify(value) : value)).join(' ')); } catch { /* a value that cannot be written */ }
    return log.apply(this, values);
  };
  // For the tools of the agent, which run in this page too.
  win.__dshProblems = () => problems.map((one) => ({ ...one }));

  // --- links ---

  function open(address) {
    const href = String(address || '').trim();
    if (!href || href.startsWith('#') || /^(javascript|data|blob|about):/i.test(href)) return false;
    tell('dsh-page-open', { href });
    return true;
  }
  // Last in line, so a page that handles its links itself goes first. The frame must never
  // follow a link: the foreign site would stand in it under the name of the artifact.
  const follow = (event) => {
    if (event.defaultPrevented || event.button > 1) return;
    const link = event.composedPath().find((element) => element.matches && element.matches('a[href],area[href]'));
    if (link && open(link.getAttribute('href'))) event.preventDefault();
  };
  win.addEventListener('click', follow);
  win.addEventListener('auxclick', follow);
  win.open = (address) => { open(address); return null; };

  // --- the place of the user, and what they filled in ---

  // Only what the user did themself. Values that a script of the page put in belong to the page,
  // and the new version of it may put in others.
  const filled = new Set();
  const unfolded = new Set();
  const scrolled = new Set();
  let typed = 0;
  const keepable = (element) => element && element.matches && element.matches('input,textarea,select') && !/^(password|file|hidden|submit|button|reset|image)$/.test(element.type);
  for (const type of ['input', 'change']) {
    win.addEventListener(type, (event) => {
      if (!event.isTrusted || !keepable(event.target)) return;
      typed = Date.now(); filled.add(event.target);
    }, true);
  }
  win.addEventListener('click', (event) => {
    const summary = event.isTrusted && event.target.closest && event.target.closest('summary');
    if (summary && summary.parentElement) unfolded.add(summary.parentElement);
  }, true);
  win.addEventListener('scroll', (event) => { if (event.target !== doc) scrolled.add(event.target); }, { capture: true, passive: true });

  const said = (element) => clip((element && element.textContent) || '', 80);
  const nameOf = {
    field: (e) => [e.tagName, e.type, e.id, e.name, /^(radio|checkbox)$/.test(e.type) ? e.value : '', e.getAttribute('aria-label') || (e.labels && said(e.labels[0])) || e.placeholder || ''].join('|'),
    details: (e) => said(e.querySelector('summary')),
    heading: (e) => `${e.tagName}|${said(e)}`,
    box: (e) => `${e.tagName}|${e.id}|${e.className}`,
  };
  const LISTS = { field: 'input,textarea,select', details: 'details', heading: 'h1,h2,h3,h4,h5,h6', box: '*' };
  // Elements by name; equal names are told apart by their order.
  function byName(kind) {
    const count = new Map(); const found = new Map();
    for (const element of doc.querySelectorAll(LISTS[kind])) {
      const name = nameOf[kind](element); const n = count.get(name) || 0;
      count.set(name, n + 1); found.set(`${name}#${n}`, element);
    }
    return found;
  }
  const named = (kind, wanted) => (wanted.size ? [...byName(kind)].filter(([, element]) => wanted.has(element)) : []);
  const valueOf = (e) => (/^(radio|checkbox)$/.test(e.type) ? e.checked : e.tagName === 'SELECT' ? [...e.options].filter((one) => one.selected).map((one) => one.value) : e.value);

  function save() {
    // The heading that is being read holds the place better than a number: the text above it may
    // have grown.
    const above = [...byName('heading')].filter(([, e]) => e.getBoundingClientRect().top < 40).pop();
    const active = doc.activeElement;
    const focus = keepable(active) ? named('field', new Set([active]))[0] : null;
    return {
      typing: Date.now() - typed < TYPING_MS,
      x: win.scrollX, y: win.scrollY,
      ...(above ? { heading: [above[0], above[1].getBoundingClientRect().top] } : {}),
      fields: named('field', filled).map(([name, e]) => [name, valueOf(e)]),
      details: named('details', unfolded).map(([name, e]) => [name, e.open]),
      boxes: named('box', scrolled).filter(([, e]) => e.scrollTop || e.scrollLeft).map(([name, e]) => [name, e.scrollLeft, e.scrollTop]),
      ...(focus ? { focus: [focus[0], active.selectionStart, active.selectionEnd] } : {}),
    };
  }

  function put(element, value) {
    if (/^(radio|checkbox)$/.test(element.type)) element.checked = value;
    else if (element.tagName === 'SELECT') for (const one of element.options) one.selected = value.includes(one.value);
    else element.value = value;
    filled.add(element);
    // The page may count, filter or show something by its fields.
    for (const type of ['input', 'change']) element.dispatchEvent(new win.Event(type, { bubbles: true }));
  }

  function restore(state, done) {
    const left = { fields: new Map((state.fields || []).map((one) => [one[0], one[1]])), details: new Map(state.details || []), boxes: new Map((state.boxes || []).map(([name, x, y]) => [name, [x, y]])) };
    let placed = false; let acted = false;
    const act = (event) => { acted = acted || event.isTrusted; };
    for (const type of ['wheel', 'pointerdown', 'keydown']) win.addEventListener(type, act, { capture: true, passive: true });
    const attempt = (i) => {
      const take = (kind, what, use) => {
        if (!what.size) return;
        const found = byName(kind);
        for (const [name, value] of [...what]) { const element = found.get(name); if (element) { what.delete(name); use(element, value); } }
      };
      take('details', left.details, (e, isOpen) => { e.open = isOpen; unfolded.add(e); });
      take('field', left.fields, put);
      take('box', left.boxes, (e, [x, y]) => { e.scrollLeft = x; e.scrollTop = y; });
      if (!placed && !acted) {
        const e = state.heading && byName('heading').get(state.heading[0]);
        const y = e ? e.getBoundingClientRect().top + win.scrollY - state.heading[1] : state.y;
        win.scrollTo({ left: state.x, top: y, behavior: 'instant' });
        placed = Math.abs(win.scrollY - y) < 2;
      }
      const all = placed && !left.fields.size && !left.details.size && !left.boxes.size;
      if (done && (all || i >= SHOWN_AT)) { done(); done = null; }
      if (!all && !acted && i + 1 < TRIES_MS.length) win.setTimeout(attempt, TRIES_MS[i + 1] - TRIES_MS[i], i + 1);
      else for (const type of ['wheel', 'pointerdown', 'keydown']) win.removeEventListener(type, act, true);
    };
    attempt(0);
  }

  // Later than the rest: nothing in a page that is still hidden can take the focus.
  function focusOn([name, from, to]) {
    const element = byName('field').get(name);
    if (!element) return;
    element.focus({ preventScroll: true });
    try { element.setSelectionRange(from, to); } catch { /* not a text field */ }
  }

  win.addEventListener('message', (event) => {
    if (event.source !== panel || !event.data) return;
    const { type, id, state, focus } = event.data;
    if (type === 'dsh-page-save') tell('dsh-page-done', { id, state: save() });
    if (type === 'dsh-page-focus' && focus) focusOn(focus);
    if (type === 'dsh-page-restore') restore(state || {}, () => tell('dsh-page-done', { id }));
  });

  tell('dsh-page-here');
}
