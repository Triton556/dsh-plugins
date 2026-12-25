// The functions of a program, inside the sandbox. They only check what they are given,
// pass it on and put the answers into a readable form; what happens on a page is decided
// in the extension. __call, __print and __pause are the three ways out (worker.mjs).
(() => {
  const [call, print, wait] = [globalThis.__call, globalThis.__print, globalThis.__pause];
  for (const name of ['__call', '__print', '__pause']) delete globalThis[name];

  class BrowserError extends Error { constructor(code, message) { super(`${code}: ${message}`); this.name = 'BrowserError'; this.code = code; } }
  const fail = (code, message) => { throw new BrowserError(code, message); };
  const q = (value) => JSON.stringify(value);
  const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof RegExp);

  // A regular expression travels as its two texts.
  const packed = (value) => (value instanceof RegExp ? { source: value.source, flags: value.flags } : Array.isArray(value) ? value.map(packed) : plainObject(value) ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, packed(one)])) : value);
  let used = []; // numbers of tabs, the one used last at the end
  const left = (id) => { used = used.filter((one) => one !== id); };
  const use = (id) => { left(id); used.push(id); };
  const send = async (op, args = {}, tab, say) => {
    if (tab) use(tab.id);
    const answer = JSON.parse(await call(op, q({ args: packed(args), ...(tab ? { tabId: tab.id, saw: seen.has(tab.id) } : {}), ...(say ? { say } : {}) })));
    if (answer.error) { if (tab && answer.error.code === 'TAB_CLOSED') left(tab.id); throw new BrowserError(answer.error.code, answer.error.message); }
    return answer.data;
  };
  const seen = new Set(); // tabs that were looked at

  const known = (value, names, where) => {
    if (!plainObject(value)) fail('INVALID_ARGUMENT', `${where} takes {${names.join(', ')}}. Nothing was done.`);
    for (const key of Object.keys(value)) if (!names.includes(key)) fail('INVALID_ARGUMENT', `${where} does not know "${key}". It takes: ${names.join(', ')}. Nothing was done.`);
    return value;
  };
  const empty = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && (!value.length || value.some(empty)));

  class Element { constructor({ twin, depth, ...item }, tab) { Object.assign(this, item); hidden(this, 'tab', tab); hidden(this, 'twin', twin); hidden(this, 'depth', depth); } }
  const hidden = (object, key, value) => Object.defineProperty(object, key, { value, enumerable: false });
  /* line.mjs */

  // --- inspect ---
  // A program gets a page whole and can search it; only printing it whole is cut. Two such
  // pages were most of what an agent read in ten programs.
  const PAGE_PRINTED = 12000; const HEADINGS_TOLD = 12; const LOOKS_KEPT = 5;
  const looks = []; // what tab.look() gave lately: { all, from }
  const page = (value) => {
    const look = value.length > PAGE_PRINTED && looks.findLast((one) => one.all === value);
    if (!look) return value;
    const lines = value.split('\n'); let size = 0; let till = 0;
    while (till < lines.length && size + lines[till].length < PAGE_PRINTED) { size += lines[till].length + 1; till += 1; }
    till = Math.max(till, 1);
    const at = (i) => look.from + i;
    // The numbers count what this look() found, so the way on names the same words.
    const same = Object.entries(look.what).filter(([key]) => key !== 'from').map(([key, one]) => `${key}: ${Array.isArray(one) ? `[${one.map((word) => (word instanceof RegExp ? String(word) : q(word))).join(', ')}]` : one instanceof RegExp ? String(one) : q(one)}, `).join('');
    const headings = lines.flatMap((one, i) => (i >= till && one.startsWith('heading ') ? [`${at(i)} ${one.slice(8, 70)}`] : []));
    return `${lines.slice(0, till).join('\n')}\n… lines ${at(till)} to ${at(lines.length - 1)} are not printed.${headings.length ? ` Headings there: ${headings.slice(0, HEADINGS_TOLD).join(', ')}${headings.length > HEADINGS_TOLD ? ', …' : ''}.` : ''} To go on: tab.look({${same}from: ${at(till)}}).${same ? '' : ' Or only what you need: tab.look({row: "words"}), tab.look({role: "button"}).'}`;
  };
  const text = (value, depth, seenHere) => {
    if (typeof value === 'string') return depth ? q(value) : page(value);
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? `function ${value.name || ''}`.trim() : typeof value === 'bigint' ? `${value}n` : String(value);
    if (value instanceof Element) return line(value);
    if (value instanceof Tab) return `tab ${value.id} ${q(value.title || '')} ${value.url || ''}`.trim();
    if (value instanceof Promise || typeof value.then === 'function') return 'a Promise: put await before it';
    if (value instanceof Error) return value.message && value.code ? value.message : `${value.name}: ${value.message}`;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    if (value instanceof RegExp) return String(value);
    if (value[IMAGE]) return '[picture]';
    if (seenHere.includes(value)) return '[the same again]';
    if (depth > 6) return '…';
    const below = [...seenHere, value];
    if (value instanceof Map) value = Object.fromEntries([...value].map(([key, one]) => [String(key), one]));
    if (value instanceof Set) value = [...value];
    const list = Array.isArray(value);
    const parts = list ? value.map((one) => text(one, depth + 1, below)) : Object.entries(value).map(([key, one]) => `${/^[\w$]+$/.test(key) ? key : q(key)}: ${text(one, depth + 1, below)}`);
    const [from, to] = list ? ['[', ']'] : ['{', '}'];
    const flat = `${from}${list ? '' : ' '}${parts.join(', ')}${list ? '' : ' '}${to}`;
    if (!parts.length) return from + to;
    if (flat.length <= 110 && !flat.includes('\n') && !(list && value.some((one) => one instanceof Element || one instanceof Tab))) return flat;
    // One element, tab or record to a line reads best and costs least.
    return `${from}\n${parts.map((part) => '  ' + part.replace(/\n/g, '\n  ')).join(list && value.every((one) => one instanceof Element || one instanceof Tab) ? '\n' : ',\n')}\n${to}`;
  };
  const IMAGE = Symbol('picture');
  const inspect = (...values) => {
    const pictures = []; const find = (value) => { if (value && typeof value === 'object') { if (value[IMAGE]) pictures.push(value[IMAGE]); else if (Array.isArray(value)) value.forEach(find); } };
    values.forEach(find);
    print(q({ text: values.map((value) => text(value, 0, [])).join(' '), pictures }));
  };

  // Steps that were refused while nobody waited for them. The program would end as if all
  // was well, so they are told at its end.
  let refused = [];
  globalThis.__lost = () => { const lost = refused.filter((one) => !one.received()).map((one) => one.message); refused = []; return lost.join('\n'); };

  // An answer that is not waited for must not look like an empty one.
  const awaited = (name, promise, taken) => new Proxy(promise, { get(own, key) {
    if (['then', 'catch', 'finally'].includes(key)) { taken(); return own[key].bind(own); }
    if (typeof key === 'symbol' || key === 'constructor' || key === 'toJSON') return own[key];
    return fail('NO_AWAIT', `put await before ${name}(…): what it returns is not there yet, so "${key}" cannot be read`);
  } });
  const steps = (type, name, methods) => { for (const method of methods) { const run = type.prototype[method]; type.prototype[method] = function step(...given) {
    // After an await the engine no longer knows from which line a step was called.
    const { stack } = new Error();
    let taken = false;
    const done = run.apply(this, given).catch((error) => { if (!/program:/.test(error.stack)) error.stack = stack; throw error; });
    done.catch((error) => { if (!taken) refused.push({ message: error.message, received: () => taken }); });
    return awaited(`${name}.${method}`, done, () => { taken = true; });
  }; } };
  // A name that does not exist is answered with those that do.
  const guard = (object, name, also) => new Proxy(object, { get(own, key) {
    if (typeof key === 'symbol' || key in own || ['then', 'toJSON', 'length', 'inspect'].includes(key)) { const value = own[key]; return typeof value === 'function' ? value.bind(own) : value; }
    const all = [...new Set([...Object.getOwnPropertyNames(Object.getPrototypeOf(own)), ...Object.keys(own)])].filter((one) => one !== 'constructor' && !one.startsWith('_'));
    return fail('NO_FUNCTION', `there is no ${name}.${key}.${also[key] ? ` Use ${also[key]}.` : ''} There are: ${all.join(', ')}`);
  } });

  const expected = (expect, where) => {
    if (expect === undefined) return {};
    if (empty(expect)) fail('INVALID_ARGUMENT', `${where}: expect is empty. Nothing was done.`);
    const e = typeof expect === 'string' || expect instanceof RegExp ? { text: expect } : { ...known(expect, ['text', 'url', 'selector', 'gone', 'timeout'], `${where}: expect`) };
    if (typeof e.gone === 'string' || e.gone instanceof RegExp) { e.text = e.gone; e.gone = true; }
    if (e.text instanceof RegExp) { e.pattern = { source: e.text.source, flags: e.text.flags }; e.text = String(e.text); }
    if (e.timeout !== undefined) { e.timeoutMs = e.timeout; delete e.timeout; }
    if (empty(e.text) && empty(e.url) && empty(e.selector)) fail('INVALID_ARGUMENT', `${where}: expect needs a text that appears, or {gone: "text"}. Nothing was done.`);
    return { expect: e };
  };
  const described = (target, where) => {
    if (target instanceof Element) return target.ref ? { ref: target.ref } : { target: { role: target.role, name: target.name, ...(target.row ? { row: target.row } : {}) } };
    if (typeof target === 'string') return { target: { name: target } };
    known(target, ['role', 'name', 'row'], where);
    if (!Object.keys(target).length) fail('INVALID_ARGUMENT', `${where}: say which element is meant: {role, name, row}. Nothing was done.`);
    for (const [key, value] of Object.entries(target)) if (empty(value)) fail('INVALID_ARGUMENT', `${where}: ${key} is ${value === '' ? 'empty' : String(value)}, so it does not say which element is meant. Nothing was done.`);
    return { target };
  };
  const told = (target) => (typeof target === 'string' ? q(target) : target instanceof Element ? line(target, true) : [target.role, target.name && (target.name instanceof RegExp ? String(target.name) : q(target.name)), target.row !== undefined && `in ${[target.row].flat().map((one) => (one instanceof RegExp ? String(one) : q(String(one)))).join(' + ')}`].filter(Boolean).join(' '));

  const CHANGES_TOLD = 12; const GONE_TOLD = 4;
  const places = new Map(); // number of a tab -> what it showed last, for browser.tab(number)
  class Tab {
    constructor(data) { this.id = data.tabId ?? data.id; const met = places.get(this.id) || {}; this.url = data.url ?? met.url; this.title = data.title ?? met.title; places.set(this.id, { url: this.url, title: this.title }); if (data.control === 'you') this.yours = true; else if (data.control) this.heldBy = data.control; if (data.active) this.active = true; }
    _now(data) { if (data.url) this.url = data.url; if (data.title !== undefined) this.title = data.title; places.set(this.id, { url: this.url, title: this.title }); return data; }
    async _items() { const data = this._now(await send('look', {}, this)); seen.add(this.id); return data.items.map((item) => new Element(item, this)); }
    async look(what = {}) {
      known(what, ['role', 'name', 'row', 'from'], 'tab.look'); const { from = 1 } = what; if (!Number.isInteger(from) || from < 1) fail('INVALID_ARGUMENT', 'tab.look: from is the number of a line, such as {from: 200}'); const all = await this._items(); const list = [];
      // A dialog is what stands in it.
      let within = Infinity; // depth of the dialog that is being listed
      for (const e of all) {
        if (e.depth <= within) within = matches(e, what) && /dialog$/.test(e.role) ? e.depth : Infinity;
        if (e.depth > within || matches(e, what)) list.push(e);
      }
      if (list.length >= from) {
        const found = list.slice(from - 1).map((e) => line(e, what.row !== undefined)).join('\n');
        looks.push({ all: found, from, what }); if (looks.length > LOOKS_KEPT) looks.shift();
        return found;
      }
      return list.length ? `there are only ${list.length} lines` : Object.keys(what).length ? 'nothing on the page fits that' : 'the page shows nothing yet'; }
    async all(what = {}) { known(what, ['role', 'name', 'row'], 'tab.all'); return (await this._items()).filter((e) => matches(e, what)); }
    async text() { let all = ''; let offset = 0; do { const part = this._now(await send('text', { maxChars: 100000, offset }, this)); all += part.text; offset = part.nextOffset; } while (offset); seen.add(this.id); return all; }
    async picture(options = {}) { known(options, ['of', 'fullPage'], 'tab.picture'); const data = await send('shot', { ...(options.fullPage ? { fullPage: true } : {}), ...(options.of ? described(options.of, 'tab.picture: of') : {}) }, this); const image = {}; hidden(image, IMAGE, data.picture); return image; }
    async click(target, options = {}) { known(options, ['expect', 'button', 'double', 'modifiers', 'again'], 'tab.click'); const { expect, ...rest } = options;
      // A point in the visible part, as tab.picture() shows it: for maps and drawings.
      if (plainObject(target) && Array.isArray(target.at)) return this._step('point', { at: target.at, ...(rest.double ? { double: true } : {}), ...expected(expect, 'tab.click') }, `click at ${target.at.join(', ')}`);
      return this._step('click', { ...described(target, 'tab.click'), ...rest, ...expected(expect, 'tab.click') }, `click ${told(target)}`); }
    // Clicks and gives the file: tab.download(target or address, {to: "name in the working folder"}).
    async download(what, options = {}) {
      known(options, ['to', 'timeout'], 'tab.download');
      const direct = typeof what === 'string' && /^(https?|blob|data):/i.test(what);
      const args = { ...(what === undefined ? {} : direct ? { url: what } : described(what, 'tab.download')), ...(options.to === undefined ? {} : { to: String(options.to) }), ...(options.timeout ? { timeoutMs: options.timeout } : {}) };
      const { file } = await send('download', args, this, `download ${what === undefined ? 'the last file' : told(what)}`);
      return { name: file.name, path: file.path, size: file.size, type: file.type };
    }
    async drag(from, to) {
      const by = plainObject(to) && Array.isArray(to.by) ? { by: to.by } : { to: described(to, 'tab.drag: to') };
      return this._step('drag', { from: described(from, 'tab.drag: from'), ...by }, `drag ${told(from)} ${by.by ? `by ${by.by.join(', ')}` : `onto ${told(to)}`}`);
    }
    async log(options = {}) { known(options, ['errors'], 'tab.log'); return (await send('log', options, this)).messages; }
    async requests(options = {}) { known(options, ['match', 'failed'], 'tab.requests'); return (await send('requests', options, this)).requests; }
    async pdf(name, options = {}) { known(options, ['landscape'], 'tab.pdf'); if (empty(name)) fail('INVALID_ARGUMENT', 'tab.pdf needs a name for the file: tab.pdf("page.pdf"). Nothing was done.'); const { path, size } = await send('pdf', { to: String(name), ...options }, this); return { path, size }; }
    // A name begins a film, false ends it and gives { path, seconds, size }.
    async record(name) { if (name !== false && (typeof name !== 'string' || !name)) fail('INVALID_ARGUMENT', 'tab.record: give a name to begin, tab.record("demo.webm"), and tab.record(false) to end. Nothing was done.'); return send('record', name === false ? { on: false } : { on: true, to: /\.webm$/i.test(name) ? name : `${name}.webm` }, this, name === false ? 'end the recording' : `record ${name}`); }
    async phone(size = true) { if (typeof size !== 'boolean') known(size, ['width', 'height'], 'tab.phone'); return this._step('phone', size === false ? { on: false } : { on: true, ...(size === true ? {} : size) }, size === false ? 'leave the phone view' : 'phone view'); }
    async hover(target, options = {}) { known(options, ['expect'], 'tab.hover'); return this._step('hover', { ...described(target, 'tab.hover'), ...expected(options.expect, 'tab.hover') }, `hover ${told(target)}`); }
    async fill(values, options = {}) {
      known(options, ['expect'], 'tab.fill');
      const list = Array.isArray(values) ? values : Object.entries(plainObject(values) ? values : fail('INVALID_ARGUMENT', 'tab.fill takes {"Label": value, …}. Nothing was done.')).map(([name, value]) => ({ name, value }));
      if (!list.length) fail('INVALID_ARGUMENT', 'tab.fill: no field was named. Nothing was done.');
      const fields = list.map((field) => { known(field, ['name', 'role', 'row', 'value'], 'tab.fill'); if (empty(field.name)) fail('INVALID_ARGUMENT', 'tab.fill: a field has no name. Nothing was done.'); if (field.value === undefined || field.value === null) fail('INVALID_ARGUMENT', `tab.fill: the value for ${q(field.name)} is ${field.value}. Nothing was done.`); return { ...field, value: String(field.value) }; });
      return this._step('fill', { fields, ...expected(options.expect, 'tab.fill') }, `fill ${fields.map((field) => q(field.name)).join(', ')}`);
    }
    async type(value, options = {}) { known(options, ['into', 'submit', 'expect', 'again'], 'tab.type'); if (typeof value === 'object' && value) fail('INVALID_ARGUMENT', 'tab.type: the text comes first, then the field: tab.type("text", {into: {name: "…"}}). Nothing was done.'); if (empty(value)) fail('INVALID_ARGUMENT', 'tab.type: the text is empty. Nothing was done.'); return this._step('type', { text: String(value), ...(options.into ? described(options.into, 'tab.type: into') : {}), ...(options.submit ? { submit: true } : {}), ...(options.again ? { again: true } : {}), ...expected(options.expect, 'tab.type') }, `type${options.into ? ` into ${told(options.into)}` : ''}${options.submit ? ' and press Enter' : ''}`); }
    async key(keys, options = {}) { known(options, ['expect', 'again'], 'tab.key'); return this._step('key', { keys: String(keys), ...(options.again ? { again: true } : {}), ...expected(options.expect, 'tab.key') }, `press ${keys}`); }
    async scroll(options = {}) { known(options, ['to', 'by', 'find', 'in'], 'tab.scroll'); const { find, in: inside, by, ...rest } = options; return this._step('scroll', { ...rest, ...(by !== undefined ? { by } : {}), ...(find ? { to: 'end', ...expected(find, 'tab.scroll') } : {}), ...(inside ? described(inside, 'tab.scroll: in') : {}) }); }
    async wait(expect, options = {}) { const { expect: e } = expected(plainObject(expect) ? { ...expect, ...options } : { text: expect, ...options }, 'tab.wait'); const data = this._now(await send('wait', e, this)); if (!data.met) fail('NOT_YET', `${q(e.text || e.url || e.selector)} ${e.gone ? 'is still there' : 'did not appear'} after ${Math.round(data.elapsedMs / 1000)} s. Look at the page: inspect(await tab.look()).`); return true; }
    async dialog(accept, value) { if (typeof accept !== 'boolean') fail('INVALID_ARGUMENT', 'tab.dialog takes true for OK or false for Cancel, and the text of a prompt as the second value. Nothing was done.'); return this._step('dialog', { accept, ...(value === undefined ? {} : { text: String(value) }) }, `answer ${accept ? 'OK' : 'Cancel'}`); }
    async goto(url) { return this._step('navigate', { url: String(url) }, `open ${url}`); }
    async back() { return this._step('navigate', { action: 'back' }, 'go back'); }
    async forward() { return this._step('navigate', { action: 'forward' }, 'go forward'); }
    async reload() { return this._step('navigate', { action: 'reload' }, 'reload'); }
    async upload(files, options = {}) { known(options, ['into', 'expect'], 'tab.upload'); return this._step('upload', { files: [files].flat().map(String), ...(options.into ? described(options.into, 'tab.upload: into') : {}), ...expected(options.expect, 'tab.upload') }, `upload ${[files].flat().join(', ')}`); }
    async claim() { return this._now(await send('claim', {}, this)) && undefined; }
    async release() { await send('release', {}, this); }
    async close() { const data = await send('close', {}, this, 'close the tab'); if (data.closed) left(this.id); return data.closed ? undefined : { closed: false, dialog: data.after?.dialog?.message }; }
    // What came of a step: only what is there.
    async _step(op, args, say) {
      const data = await send(op, args, this, say); const after = data.after || {}; const out = {};
      if (after.url) this._now(after);
      if (after.navigated) out.url = after.url;
      if (after.closed) out.closed = true;
      if (after.dialog) out.dialog = after.dialog.message;
      if (after.newTabs?.length) out.newTabs = after.newTabs.map(handle);
      if (after.fileChooser) out.asksForFile = true;
      if (after.warning) out.note = after.warning;
      if (after.copied) out.copied = after.copied;
      if (after.downloads) out.downloads = after.downloads;
      if (data.scroll) { if (data.scroll.stopped) out.stopped = data.scroll.stopped; const { top, view, height } = data.scroll; if (height) out.at = top + view >= height - 4 ? 'end' : `${top} of ${Math.max(height - view, 0)}`; }
      const other = (data.filled || []).filter((one) => one.note).map((one) => `${one.name}: ${one.note}`);
      if (other.length) out.note = other.join('; ');
      if (data.changes?.changed?.length) {
        const lines = data.changes.changed.map((one) => one.replace(/^\s*s\d+e\d+ /, '')); const more = lines.length - CHANGES_TOLD + (data.changes.more || 0);
        out.changed = [...lines.slice(0, CHANGES_TOLD), ...(more > 0 ? [`… and ${more} more`] : [])];
      }
      if (data.changes?.gone) { const more = data.changes.goneTotal - GONE_TOLD; out.gone = [...data.changes.gone.slice(0, GONE_TOLD), ...(more > 0 ? [`… and ${more} more`] : [])]; }
      return out;
    }
  }
  const { has } = (/* words.mjs */)();
  const matches = (e, what) => {
    const fits = (value, want) => (want instanceof RegExp ? new RegExp(want.source, want.flags.replace(/[gy]/g, '')).test(value || '') : has(value, want));
    return (what.role === undefined || e.role === String(what.role).toLowerCase()) && (what.name === undefined || fits(e.name, what.name)) && (what.row === undefined || [what.row].flat().every((want) => fits(e.row, want)));
  };
  const ACTIONS = ['look', 'all', 'text', 'picture', 'click', 'hover', 'fill', 'type', 'key', 'scroll', 'wait', 'dialog', 'goto', 'back', 'forward', 'reload', 'upload', 'claim', 'release', 'close', 'download', 'drag', 'log', 'requests', 'pdf', 'phone', 'record'];
  steps(Tab, 'tab', ACTIONS);
  const TAB_ALSO = { find: 'tab.all({role, name, row})', query: 'tab.all({role, name, row})', querySelector: 'tab.all({role, name, row})', locator: 'tab.all({role, name, row})', getByRole: 'tab.click({role, name, row})', getByText: 'tab.all({name})', press: 'tab.key("ENTER")', check: 'tab.fill({"Label": true})', select: 'tab.fill({"Label": "option"})', selectOption: 'tab.fill({"Label": "option"})', screenshot: 'tab.picture()', content: 'tab.look() or tab.text()', html: 'tab.look() or tab.text()', evaluate: 'tab.all({role, name, row}) and plain JavaScript on the list', waitFor: 'tab.wait("text")', waitForSelector: 'tab.wait("text")', innerText: 'tab.text()', navigate: 'tab.goto(url)', open: 'tab.goto(url)', refresh: 'tab.reload()', accept: 'tab.dialog(true)', dragTo: 'tab.drag(from, to)', dragAndDrop: 'tab.drag(from, to)', console: 'tab.log()', errors: 'tab.log({errors: true})', network: 'tab.requests()', mobile: 'tab.phone()', viewport: 'tab.phone({width, height})', resize: 'tab.phone({width, height})', print: 'tab.pdf("name.pdf")', video: 'tab.record("name.webm")', stopRecording: 'tab.record(false)' };
  const handle = (data) => guard(new Tab(data), 'tab', TAB_ALSO);

  class Browser {
    async open(url, options = {}) { known(options, ['label', 'resume'], 'browser.open'); const data = await send('open', { url: String(url), ...options }, undefined, `open ${url}`); seen.add(data.tabId); use(data.tabId); const tab = handle(data); if (data.after?.dialog) hidden(tab, 'question', data.after.dialog.message); return tab; }
    tab(id = used.at(-1)) { const number = Number(id?.id ?? id); if (!Number.isInteger(number)) fail('INVALID_ARGUMENT', 'browser.tab takes the number of a tab, as browser.tabs() shows it'); return handle({ tabId: number }); }
    async tabs(match) { const data = await send('tabs', match ? { match: String(match) } : {}); return data.tabs.filter((tab) => match || tab.control === 'you').map(handle); }
    async history(match, options = {}) { known(options, ['days'], 'browser.history'); return (await send('history', { match: match === undefined ? '' : String(match), ...options })).pages; }
    async read(urls, options = {}) {
      known(options, ['wait'], 'browser.read'); if (!Array.isArray(urls)) fail('INVALID_ARGUMENT', 'browser.read takes a list: [url, …]');
      const out = Array(urls.length); let next = 0;
      await Promise.all(Array.from({ length: Math.min(5, urls.length) }, async () => {
        while (next < urls.length) {
          const i = next; next += 1; let tab;
          try { tab = await browser.open(urls[i]); if (options.wait) await tab.wait(options.wait); out[i] = { url: urls[i], title: tab.title, text: await tab.text() }; }
          catch (error) { out[i] = { url: urls[i], error: error.message }; }
          if (tab) await tab.close().catch(() => {});
        }
      }));
      return out;
    }
    async status(accept) { const code = accept?.accept ?? accept; return (await send('status', code ? { accept: String(code) } : {})).text; }
  }
  steps(Browser, 'browser', ['open', 'tabs', 'history', 'read', 'status']);
  const browser = guard(new Browser(), 'browser', { newPage: 'browser.open(url)', goto: 'browser.open(url)', page: 'browser.tab(id)', pages: 'browser.tabs()', close: 'tab.close()', claim: 'browser.tab(id).claim()' });

  const pause = (ms) => wait(Number(ms) || 0);
  const timers = new Map(); let count = 0;
  const give = { browser, inspect, pause, sleep: pause, console: Object.freeze({ log: inspect, info: inspect, warn: inspect, error: inspect, debug: inspect }),
    setTimeout: (run, ms, ...given) => { const id = (count += 1); timers.set(id, true); wait(Number(ms) || 0).then(() => { if (timers.delete(id)) run(...given); }); return id; }, clearTimeout: (id) => { timers.delete(id); } };
  for (const [name, value] of Object.entries(give)) Object.defineProperty(globalThis, name, { value, writable: false, configurable: false, enumerable: false });
})();
