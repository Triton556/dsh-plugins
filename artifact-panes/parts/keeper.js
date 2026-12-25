// Runs inside every artifact, before the scripts of the page. The panel cannot look into the
// page (it has an origin of its own), so this part tells what the panel needs to know: that the
// page is still there, what went wrong in it, which link was pressed, and where the user was
// when the file changes under them.
//
// It talks to the panel through a port of its own. The scripts of the page cannot reach that
// port: a press of the user is told only here, so no page can make one up. Therefore everything
// that touches the port or the clock is taken before the page could put something else there.

const MAX_PROBLEMS = 20;
const TELL_MS = 250;      // errors come in bursts
const TYPING_MS = 1500;   // younger than this, and the user is in the middle of a word
const TRIES_MS = [0, 60, 200, 500, 1200]; // pages build parts of themselves after loading
const SHOWN_AT = 3;       // after this try the page may be shown, found or not

export function installKeeper(win, { lines = 0 } = {}) {
  const doc = win.document;
  const { apply } = Reflect;
  const { port1: port, port2: other } = new win.MessageChannel();
  const { postMessage } = port;
  const dataOf = Object.getOwnPropertyDescriptor(win.MessageEvent.prototype, 'data').get;
  const tell = (type, more) => apply(postMessage, port, [{ type, ...more }]);
  const clip = (value, size = 300) => String(value).replace(/\s+/g, ' ').trim().slice(0, size);

  // --- what went wrong ---

  const problems = [];
  let telling = 0;
  function note(kind, text, where = '') {
    const one = { kind, text: clip(text), where: clip(where, 200) };
    if (/^ResizeObserver loop/.test(one.text)) return; // the browser says so of healthy pages
    const same = problems.find((other) => other.kind === one.kind && other.text === one.text && other.where === one.where);
    if (same) same.times += kind === 'blocked' ? 0 : 1; // the policy stands twice, and both tell
    else if (problems.length < MAX_PROBLEMS) problems.push({ ...one, times: 1 });
    if (!telling) telling = win.setTimeout(() => { telling = 0; tell('dsh-page-problems', { problems }); }, TELL_MS);
  }
  function onError(event) {
    const element = event.target;
    if (!element || element === win || !element.tagName) { note('script', event.message, event.lineno > lines ? `line ${event.lineno - lines}` : ''); return; }
    const addressOf = () => element.getAttribute('src') || element.getAttribute('href') || '';
    const address = addressOf();
    // What the network ban stops is told by the ban itself.
    if (/^(https?:)?\/\//i.test(address)) return;
    // Many pages put another picture in the place of one that is missing.
    win.setTimeout(() => { if (element.isConnected && addressOf() === address) note('file', address.slice(0, 200), element.tagName.toLowerCase()); }, TELL_MS);
  }
  const log = win.console.error;
  win.console.error = function error(...values) {
    try { note('console', values.map((value) => (value && value.message) || (typeof value === 'object' ? JSON.stringify(value) : value)).join(' ')); } catch { /* a value that cannot be written */ }
    return log.apply(this, values);
  };
  // For the tools of the agent, which run in this page too.
  win.__dshProblems = () => problems.map((one) => ({ ...one }));

  // --- links ---

  const hrefOf = (element) => element.getAttribute('href') ?? element.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  // The frame must never follow a link: the foreign site would stand in it under the name of
  // the artifact. "#part" and scripts stay in the page.
  const staysHere = (href) => /^(#|javascript:)/i.test(href);
  const leadsNowhere = (href) => !href || /^(data|blob|about):/i.test(href);
  function follow(event) {
    if (event.defaultPrevented || event.button > 1) return;
    const link = event.composedPath().find((element) => element.matches && element.matches('a,area') && hrefOf(element) !== null);
    const href = link && hrefOf(link).trim();
    if (!link || staysHere(href) || link.hasAttribute('download')) return;
    event.preventDefault();
    if (!leadsNowhere(href)) tell('dsh-page-open', { href });
  }
  // Behind everything the page itself has at the window, so that its own router goes first.
  function last(event) { win.removeEventListener(event.type, follow); win.addEventListener(event.type, follow); }
  win.open = (address) => { const href = String(address || '').trim(); if (!leadsNowhere(href) && !staysHere(href)) tell('dsh-page-open', { href }); return null; };

  // --- the place of the user, and what they filled in ---

  // Only what the user did themself. Values that a script of the page put in belong to the page,
  // and the new version of it may put in others.
  const filled = new Map();    // field -> its surroundings before the user touched it
  const unfolded = new Set();
  const scrolled = new Set();
  let missing = {};            // what this version had no place for; the next one may have it again
  let typed = 0;

  const FIELDS = 'input,textarea,select,[contenteditable]';
  const isEditor = (element) => element.isContentEditable && !element.parentElement?.isContentEditable;
  const isTick = (element) => /^(radio|checkbox)$/.test(element.type);
  function fieldOf(target) {
    if (!target || !target.matches) return null;
    if (target.matches('input,textarea,select')) return /^(password|file|hidden|submit|button|reset|image)$/.test(target.type) ? null : target;
    let editor = target.isContentEditable ? target : null;
    while (editor && editor.parentElement?.isContentEditable) editor = editor.parentElement;
    return editor;
  }
  const said = (element, size = 80) => clip((element && element.textContent) || '', size);
  // A field without a name of its own is known by the words around it, as they were before the
  // user touched it: a slider may write its value into its label.
  const aroundOf = (e) => (e.id ? '' : [e.getAttribute('aria-label') || e.getAttribute('placeholder') || '', said(e.closest('label')), said(e.closest('li,tr,dd,p,fieldset,[role=row],[role=listitem]'), 160), isEditor(e) ? said(e) : ''].join('|'));
  function touch(field) { if (!filled.has(field)) filled.set(field, aroundOf(field)); }

  function onInput(event) {
    if (!event.isTrusted) return;
    tell('dsh-page-press', { typing: true });
    const field = fieldOf(event.composedPath()[0]);
    if (!field) return;
    typed = Date.now(); touch(field);
  }
  function onClick(event) {
    if (event.isTrusted) tell('dsh-page-press');
    last(event);
    const summary = event.isTrusted && event.target.closest && event.target.closest('summary');
    if (summary && summary.parentElement) unfolded.add(summary.parentElement);
  }
  function onScroll(event) { if (event.target !== doc) scrolled.add(event.target); }

  // Everything of a kind by name. Equal names are told apart by their order, which holds only
  // while there are as many of them: `count` says how many.
  function named(elements, nameOf) {
    const groups = new Map();
    for (const element of elements) { const name = nameOf(element); if (!groups.has(name)) groups.set(name, []); groups.get(name).push(element); }
    return groups;
  }
  const ownName = (e) => [e.tagName, e.type || '', e.id, e.getAttribute('name') || '', isTick(e) ? e.getAttribute('value') || '' : ''].join('|');
  const hasOwnName = (e) => Boolean(e.id || e.getAttribute('name'));
  const KINDS = {
    fields: { all: () => [...doc.querySelectorAll(FIELDS)].filter((e) => fieldOf(e) === e), name: (e) => `${ownName(e)}|${filled.get(e) ?? aroundOf(e)}` },
    details: { all: () => doc.querySelectorAll('details'), name: (e) => e.id || said(e.querySelector('summary')) },
    boxes: { all: () => doc.querySelectorAll('*'), name: (e) => `${e.tagName}|${e.id}|${e.getAttribute('class') || ''}` },
  };
  // [name, order, count, value, own name]
  function kept(kind, wanted, valueOf) {
    if (!wanted.size) return [];
    const { all, name } = KINDS[kind]; const elements = [...all()];
    const groups = named(elements, name); const own = kind === 'fields' ? named(elements, ownName) : null;
    return elements.filter((e) => wanted.has(e)).map((e) => { const group = groups.get(name(e)); return [name(e), group.indexOf(e), group.length, valueOf(e), own && hasOwnName(e) && own.get(ownName(e)).length === 1 ? ownName(e) : '']; });
  }
  function finder(kind) {
    const { all, name } = KINDS[kind]; const elements = [...all()];
    const groups = named(elements, name); const own = kind === 'fields' ? named(elements, ownName) : null;
    return ([wanted, order, count, , ownWanted]) => {
      const group = groups.get(wanted);
      if (group && group.length === count) return group[order];
      const same = ownWanted && own.get(ownWanted);
      return same && same.length === 1 ? same[0] : null;
    };
  }

  const boxed = (e) => e.getClientRects().length > 0;
  // A title that stays while the page scrolls says nothing about the place.
  function floats(e) {
    for (let up = e; up; up = up.parentElement) if (/^(fixed|sticky)$/.test(win.getComputedStyle(up).position)) return true;
    return false;
  }
  const headings = () => [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const headingName = (e) => `${e.tagName}|${said(e)}`;
  // The heading that is being read holds the place better than a number: the text above it may
  // have grown.
  function reading() {
    const all = headings();
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const e = all[i];
      if (!boxed(e) || e.getBoundingClientRect().top >= 40 || floats(e)) continue;
      const same = all.filter((one) => headingName(one) === headingName(e));
      return [headingName(e), same.indexOf(e), e.getBoundingClientRect().top];
    }
    return null;
  }

  const valueOf = (e) => (isTick(e) ? e.checked : e.tagName === 'SELECT' ? [...e.options].filter((one) => one.selected).map((one) => one.value) : isEditor(e) ? e.innerHTML : e.value);

  function save() {
    for (const e of filled.keys()) if (!e.isConnected) filled.delete(e);
    const focus = fieldOf(doc.activeElement);
    // Of a radio group only the pressed one says anything.
    const fields = kept('fields', filled, valueOf).filter(([name, , , value]) => value !== false || !name.startsWith('INPUT|radio'));
    const found = {
      fields,
      details: kept('details', unfolded, (e) => e.open),
      boxes: kept('boxes', scrolled, (e) => [e.scrollLeft, e.scrollTop]).filter(([, , , [x, y]]) => x || y),
    };
    for (const kind of Object.keys(found)) for (const one of missing[kind] || []) if (!found[kind].some((other) => other[0] === one[0] && other[1] === one[1])) found[kind].push(one);
    return {
      ...found, typing: Date.now() - typed < TYPING_MS,
      x: win.scrollX, y: win.scrollY, heading: reading(), hash: win.location.hash,
      focus: focus ? [...kept('fields', new Set([focus]), () => null)[0], focus.selectionStart ?? null, focus.selectionEnd ?? null] : null,
    };
  }

  // The page may count, filter or show something by its fields. It hears only of what changed.
  function put(element, value) {
    touch(element);
    if (valueOf(element) === value) return;
    if (isTick(element)) { if (element.disabled) element.checked = value; else element.click(); return; } // frameworks listen to the press
    if (element.tagName === 'SELECT') {
      const there = [...element.options].filter((one) => value.includes(one.value));
      if (!there.length || JSON.stringify(valueOf(element)) === JSON.stringify(value)) return;
      for (const one of element.options) one.selected = there.includes(one);
    } else if (isEditor(element)) element.innerHTML = value;
    // Past the property that frameworks lay over it, or they take the value for known.
    else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
    for (const type of ['input', 'change']) element.dispatchEvent(new win.Event(type, { bubbles: true }));
  }

  const USES = {
    details: (e, isOpen) => { e.open = isOpen; unfolded.add(e); return true; },
    fields: (e, value) => { put(e, value); return true; },
    boxes: (e, [x, y]) => { e.scrollLeft = x; e.scrollTop = y; return Math.abs(e.scrollTop - y) < 2 && Math.abs(e.scrollLeft - x) < 2; }, // it may be filled later
  };
  let run = 0;
  // `quick`: a second time, for what the user did meanwhile.
  function restore(state, quick, done) {
    const own = run += 1;
    missing = Object.fromEntries(Object.keys(USES).map((kind) => [kind, [...(state[kind] || [])]]));
    let placed = false; let acted = false;
    const act = (event) => { acted = acted || event.isTrusted; };
    for (const type of ['wheel', 'pointerdown', 'keydown']) win.addEventListener(type, act, { capture: true, passive: true });
    const end = () => { for (const type of ['wheel', 'pointerdown', 'keydown']) win.removeEventListener(type, act, true); };
    const attempt = (i) => {
      if (own !== run) { end(); return; }
      for (const [kind, use] of Object.entries(USES)) {
        if (!missing[kind].length || (acted && kind === 'boxes')) continue;
        const find = finder(kind);
        missing[kind] = missing[kind].filter((one) => { const element = find(one); return !element || !use(element, one[3]); });
      }
      if (!placed && !acted) {
        const same = state.heading ? headings().filter((e) => headingName(e) === state.heading[0]) : [];
        const e = same[state.heading?.[1]] || same[0];
        const y = e && boxed(e) ? e.getBoundingClientRect().top + win.scrollY - state.heading[2] : state.y;
        win.scrollTo({ left: state.x, top: y, behavior: 'instant' });
        placed = Math.abs(win.scrollY - y) < 2;
      }
      const all = placed && !Object.values(missing).some((list) => list.length);
      if (done && (all || quick || i >= SHOWN_AT)) { done(); done = null; }
      if (!all && i + 1 < TRIES_MS.length) win.setTimeout(attempt, TRIES_MS[i + 1] - TRIES_MS[i], i + 1); else end();
    };
    attempt(0);
  }

  // Later than the rest: nothing in a page that is still hidden can take the focus.
  function focusOn([name, order, count, , own, from, to], tries = 10) {
    const element = finder('fields')([name, order, count, null, own]);
    if (!element) return;
    element.focus({ preventScroll: true });
    if (doc.activeElement !== element) { if (tries) win.setTimeout(() => focusOn([name, order, count, null, own, from, to], tries - 1), 30); return; }
    if (isEditor(element)) { const range = doc.createRange(); range.selectNodeContents(element); range.collapse(false); win.getSelection().removeAllRanges(); win.getSelection().addRange(range); return; }
    try { element.setSelectionRange(from, to); } catch { /* not a text field */ }
  }

  port.onmessage = (event) => {
    const { type, id, state, quick, focus } = apply(dataOf, event, []);
    if (type === 'dsh-page-save') tell('dsh-page-done', { id, state: save() });
    if (type === 'dsh-page-focus' && focus) focusOn(focus);
    if (type === 'dsh-page-restore') restore(state || {}, quick, () => tell('dsh-page-done', { id }));
  };

  // --- at work ---

  let heard = false;
  function listen() {
    win.addEventListener('dsh-keeper', () => { heard = true; });
    win.addEventListener('load', (event) => { if (event.isTrusted) tell('dsh-page-loaded'); });
    win.addEventListener('pagehide', (event) => { if (event.isTrusted) tell('dsh-page-bye'); });
    win.addEventListener('error', onError, true);
    win.addEventListener('unhandledrejection', ({ reason }) => note('script', (reason && reason.message) || reason));
    doc.addEventListener('securitypolicyviolation', (event) => note('blocked', event.blockedURI, event.effectiveDirective));
    for (const type of ['beforeinput', 'input', 'change']) win.addEventListener(type, onInput, true);
    win.addEventListener('click', onClick, true);
    win.addEventListener('auxclick', last, true);
    win.addEventListener('scroll', onScroll, { capture: true, passive: true });
  }
  listen();
  win.parent.postMessage({ type: 'dsh-page-here' }, '*', [other]);
  // A page that writes itself anew with document.write is still the artifact, but the browser
  // takes all listeners away. The port stays.
  for (const name of ['open', 'write', 'writeln']) {
    const original = doc[name];
    doc[name] = function rewritten(...values) {
      const result = original.apply(this, values);
      heard = false; win.dispatchEvent(new win.Event('dsh-keeper'));
      if (!heard) listen();
      return result;
    };
  }
}
