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

import { createFields } from './fields.js';

export function installKeeper(win, { lines = 0 } = {}) {
  const doc = win.document;
  const { apply } = Reflect;
  const { port1: port, port2: other } = new win.MessageChannel();
  const { postMessage } = port;
  const dataOf = Object.getOwnPropertyDescriptor(win.MessageEvent.prototype, 'data').get;
  const tell = (type, more) => apply(postMessage, port, [{ type, ...more }]);
  const { now: clock } = win.performance;
  const time = () => apply(clock, win.performance, []);
  const blind = !win.innerWidth; // the scripts of the page run without a width, and draw empty charts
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
  // Behind everything the page itself has at the window, so that its own router goes first. If the
  // page stops the event on its way, then right there.
  function last(event) {
    win.removeEventListener(event.type, follow); win.addEventListener(event.type, follow);
    for (const name of ['stopPropagation', 'stopImmediatePropagation']) {
      const original = event[name];
      event[name] = () => { apply(original, event, []); win.queueMicrotask(() => follow(event)); };
    }
  }
  win.open = (address) => { const href = String(address || '').trim(); if (!leadsNowhere(href) && !staysHere(href)) tell('dsh-page-open', { href }); return null; };

  // --- the place of the user, and what they filled in ---

  // Only what the user did themself. Values that a script of the page put in belong to the page,
  // and the new version of it may put in others.
  const fields = createFields(win);
  const unfolded = new Set();
  const scrolled = new Set();
  let missing = {};            // what this version had no place for; the next one may have it again
  let typed = 0;

  // The panel lets a page open something or answer a question only after one of these.
  let pressed = -Infinity;
  function press(more) { pressed = time(); tell('dsh-page-press', more); }
  function onPress(event) {
    if (!event.isTrusted || event.repeat) return;
    if (event.type !== 'keydown' || event.key === 'Enter' || event.key === ' ') press();
  }
  function onClick(event) {
    last(event);
    if (!event.isTrusted) return;
    // The end of a press that is known already, or one by a screen reader, which has no beginning.
    press({ again: time() - pressed < 60000 });
    const summary = event.target.closest && event.target.closest('summary');
    if (summary && summary.parentElement) unfolded.add(summary.parentElement);
  }
  // For the tools of the agent: what they press is no press of the user.
  win.__dshAgentActs = () => { pressed = -Infinity; tell('dsh-page-press', { agent: true }); };
  function onInput(event) {
    if (!event.isTrusted) return;
    const field = fields.fieldOf(event.composedPath()[0]);
    // A script that presses a tick makes real changes of it for the browser.
    if (!field || (fields.isTick(field) && time() - pressed > 1000)) return;
    typed = Date.now();
    fields.touch(field, event.type !== 'beforeinput');
  }
  function onScroll(event) { if (event.target !== doc) scrolled.add(event.target); }

  const said = (element, size = 80) => clip((element && element.textContent) || '', size);
  // Equal names are told apart by their order, which holds only while there are as many of them.
  function named(elements, nameOf) {
    const groups = new Map();
    for (const element of elements) { const name = nameOf(element); if (!groups.has(name)) groups.set(name, []); groups.get(name).push(element); }
    return groups;
  }
  const KINDS = {
    details: { all: () => doc.querySelectorAll('details'), name: (e) => e.id || said(e.querySelector('summary')) },
    boxes: { all: () => doc.querySelectorAll('*'), name: (e) => `${e.tagName}|${e.id}|${e.getAttribute('class') || ''}` },
  };
  function kept(kind, wanted, valueOf) {
    if (!wanted.size) return [];
    const { all, name } = KINDS[kind]; const groups = named(all(), name);
    return [...wanted].filter((e) => e.isConnected).map((e) => { const group = groups.get(name(e)); return { full: name(e), order: group.indexOf(e), count: group.length, value: valueOf(e) }; });
  }
  function finderOf(kind, known) {
    if (kind === 'fields') return fields.finder(known);
    const { all, name } = KINDS[kind]; const groups = named(all(), name);
    return ({ full, order, count }) => { const group = groups.get(full); return group && group.length === count ? group[order] : null; };
  }
  // Who stands at the end of a log wants to see its end.
  const endOf = (e) => e.scrollHeight - e.clientHeight;
  const atEnd = (e) => endOf(e) > 40 && e.scrollTop > endOf(e) - 4;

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

  function save() {
    const page = doc.scrollingElement || doc.documentElement;
    const found = {
      fields: fields.save(),
      details: kept('details', unfolded, (e) => e.open),
      boxes: kept('boxes', scrolled, (e) => [e.scrollLeft, e.scrollTop, atEnd(e)]).filter(({ value: [x, y] }) => x || y),
    };
    for (const kind of Object.keys(found)) for (const one of missing[kind] || []) if (!found[kind].some((other) => other.full === one.full && other.order === one.order)) found[kind].push(one);
    return { ...found, known: fields.known(), typing: Date.now() - typed < TYPING_MS, x: win.scrollX, y: win.scrollY, end: atEnd(page), heading: reading(), hash: win.location.hash, focus: fields.focused() };
  }

  let conflicts = 0; // texts that both the user and the new version changed
  const USES = {
    details: (e, { value }) => { e.open = value; unfolded.add(e); return true; },
    fields: (e, one) => { if (fields.put(e, one)) conflicts += 1; return true; },
    boxes: (e, { value: [x, y, end] }) => { const to = end ? endOf(e) : y; e.scrollLeft = x; e.scrollTop = to; return Math.abs(e.scrollTop - to) < 2 && Math.abs(e.scrollLeft - x) < 2 && (end || to > 0); }, // it may be filled later
  };
  // The page hears of its fields again, but the user has answered its questions long ago.
  function quietly(act) {
    const { alert, confirm, prompt } = win;
    const before = new Set(doc.querySelectorAll('dialog[open]'));
    Object.assign(win, { alert: () => {}, confirm: () => true, prompt: () => null });
    try { act(); } finally { Object.assign(win, { alert, confirm, prompt }); }
    for (const dialog of doc.querySelectorAll('dialog[open]')) if (!before.has(dialog)) dialog.close();
  }
  let run = 0;
  // `quick`: a second time, for what the user did meanwhile.
  function restore(state, quick, done) {
    const own = run += 1;
    if (!quick) conflicts = 0;
    missing = Object.fromEntries(Object.keys(USES).map((kind) => [kind, [...(state[kind] || [])]]));
    let placed = false; let acted = false;
    const act = (event) => { acted = acted || event.isTrusted; };
    for (const type of ['wheel', 'pointerdown', 'keydown']) win.addEventListener(type, act, { capture: true, passive: true });
    const end = () => { for (const type of ['wheel', 'pointerdown', 'keydown']) win.removeEventListener(type, act, true); };
    const attempt = (i) => {
      if (own !== run) { end(); return; }
      for (const [kind, use] of Object.entries(USES)) {
        if (!missing[kind].length || (acted && kind === 'boxes')) continue;
        let find = finderOf(kind, state.known);
        quietly(() => {
          missing[kind] = missing[kind].filter((one) => {
            let element = find(one);
            if (element && !element.isConnected) { find = finderOf(kind, state.known); element = find(one); } // drawn anew after the one before
            return !element || !use(element, one);
          });
        });
      }
      if (!placed && !acted) {
        const same = state.heading ? headings().filter((e) => headingName(e) === state.heading[0]) : [];
        const e = same[state.heading?.[1]] || same[0];
        const page = doc.scrollingElement || doc.documentElement;
        const y = state.end ? endOf(page) : e && boxed(e) ? e.getBoundingClientRect().top + win.scrollY - state.heading[2] : state.y;
        win.scrollTo({ left: state.x, top: y, behavior: 'instant' });
        placed = Math.abs(win.scrollY - y) < 2 && (i > 0 || !state.end); // a log grows after loading
      }
      const all = placed && !Object.values(missing).some((list) => list.length);
      if (done && (all || quick || i >= SHOWN_AT)) { done(); done = null; }
      if (!all && i + 1 < TRIES_MS.length) win.setTimeout(attempt, TRIES_MS[i + 1] - TRIES_MS[i], i + 1); else end();
    };
    attempt(0);
  }

  port.onmessage = (event) => {
    const { type, id, state, quick, focus } = apply(dataOf, event, []);
    if (type === 'dsh-page-save') tell('dsh-page-done', { id, state: save() });
    if (type === 'dsh-page-focus' && focus) fields.focus(focus);
    if (type === 'dsh-page-restore') restore(state || {}, quick, () => tell('dsh-page-done', { id, state: { conflicts } }));
  };

  // --- at work ---

  let heard = false;
  function listen() {
    win.addEventListener('dsh-keeper', () => { heard = true; });
    win.addEventListener('load', (event) => { if (event.isTrusted) tell('dsh-page-loaded', { blind }); });
    win.addEventListener('pagehide', (event) => { if (event.isTrusted) tell('dsh-page-bye', { state: save(), pressed: time() - pressed < 5000 }); });
    win.addEventListener('error', onError, true);
    win.addEventListener('unhandledrejection', ({ reason }) => note('script', (reason && reason.message) || reason));
    doc.addEventListener('securitypolicyviolation', (event) => note('blocked', event.blockedURI, event.effectiveDirective));
    for (const type of ['beforeinput', 'input', 'change']) win.addEventListener(type, onInput, true);
    for (const type of ['pointerdown', 'keydown']) win.addEventListener(type, onPress, true);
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
