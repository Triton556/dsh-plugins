// Functions that run inside the page. Each one is sent as source text, so it must
// not use anything from this module or from the extension.

import { wordRules } from './words.js';

// --- reading -------------------------------------------------------------

// innerText knows tables, code and hidden parts, but nothing of what stands inside a
// web component. So the page is walked only down to its components; everything else
// is read as a whole.
export function readText(limit, offset) {
  const start = this instanceof Element ? this : document.body || document.documentElement;
  const mixed = new Set(); // elements that hold a component or a slot
  const look = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot && element.tagName !== 'SLOT') continue;
      for (let node = element; node && !mixed.has(node); node = node.parentElement) mixed.add(node);
      if (element.shadowRoot) look(element.shadowRoot);
    }
  };
  if (start) { look(start); if (start.shadowRoot || start.tagName === 'SLOT') { mixed.add(start); if (start.shadowRoot) look(start.shadowRoot); } }
  let raw = '';
  const add = (text) => { raw += text; };
  const visit = (node) => {
    if (node.nodeType === 3) {
      const { visibility, whiteSpace } = getComputedStyle(node.parentElement || node.getRootNode().host);
      if (visibility !== 'visible') return;
      if (/^(pre|break)/.test(whiteSpace)) { add(node.data); return; }
      const text = node.data.replace(/\s+/g, ' ');
      add(!raw || raw.endsWith('\n') ? text.replace(/^ /, '') : text);
      return;
    }
    // In a drawing or a formula the names are written small.
    if (node.nodeType !== 1 || ['script', 'style', 'noscript', 'template', 'title', 'desc', 'defs'].includes(node.localName)) return;
    const drawing = !(node instanceof HTMLElement);
    if (node.tagName === 'BR') { add('\n'); return; }
    const { display } = getComputedStyle(node);
    // An element without a box of its own (a slot, for one) still shows its content.
    if (display !== 'contents' && !node.checkVisibility()) return;
    const inline = drawing || /^(inline|contents)/.test(display);
    const cell = display === 'table-cell';
    if (!inline && !cell && raw && !raw.endsWith('\n')) add('\n');
    if (!mixed.has(node) && !inline) add(node.innerText);
    else {
      const slotted = node.tagName === 'SLOT' ? node.assignedNodes() : [];
      for (const child of node.shadowRoot ? node.shadowRoot.childNodes : slotted.length ? slotted : node.childNodes) visit(child);
    }
    if (cell) add('\t'); else if (!inline) add('\n');
  };
  if (start) { if (mixed.size) visit(start); else raw = start.innerText || start.textContent || ''; }
  // The indentation at the start of a line belongs to code; other runs of spaces do not count.
  const text = raw.replace(/\u00a0/g, ' ').replace(/(\S)[ \t]+/g, '$1 ').replace(/[ \t]+(?=\n|$)/g, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
  return { text: text.slice(offset, offset + limit), total: text.length };
}

// A function that runs in the page and gets the rules about words (words.js) as its first
// argument. It travels as text, so the rules are written out in front of it.
const withWords = (fn) => ({ toString: () => `function (...given) { return (${fn}).call(this, (${wordRules})(), ...given); }` });

export const matches = withWords((rules, want) => {
  const { norm } = rules;
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const roots = [document];
  for (let i = 0; i < roots.length; i += 1) for (const element of roots[i].querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot);
  if (want.selector) {
    let found;
    try { found = roots.flatMap((root) => [...root.querySelectorAll(want.selector)]); }
    catch { return { refused: 'INVALID_SELECTOR', reason: `not a valid CSS selector: ${want.selector}`, next: 'Fix the selector, or wait for visible text instead.' }; }
    return found.some((element) => visible(element) && (!want.text || norm(element.innerText || element.value).includes(norm(want.text))));
  }
  const wanted = norm(want.text);
  if (!wanted) return true;
  // Whole words: "sent for B-3" is not there because "sent for B-30" is.
  const own = want.pattern && new RegExp(want.pattern.source, want.pattern.flags.replace(/[gy]/g, ''));
  const words = own || rules.pattern(want.text);
  const says = (text) => words.test(own ? String(text || '') : norm(text));
  const whole = document.body && document.body.innerText;
  if (says(whole)) return true;
  // "4101Ship" is a number and the button beside it. Read again with a space between
  // the parts, which costs more and is needed only here.
  if (!own && norm(whole).includes(wanted)) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const partOf = (node) => node.parentElement.closest('button, a, label, option, li, td, th, dt, dd, p, h1, h2, h3, h4, h5, h6, [role]');
    let all = ''; let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim() || !node.parentElement.checkVisibility()) continue;
      const part = partOf(node);
      all += (part === last ? '' : ' ') + node.data; last = part;
    }
    if (says(all)) return true;
  }
  // What a program reads as the name of a button, "Basket, 2 items", may be a label only.
  for (const root of roots) for (const element of root.querySelectorAll('[aria-label], [title], img[alt]')) {
    if (['aria-label', 'title', 'alt'].some((label) => says(element.getAttribute(label))) && visible(element) && !element.closest('[aria-hidden="true"]')) return true;
  }
  // innerText of something that is not drawn is its whole source text, styles included.
  const drawn = (element) => {
    if (element.checkVisibility()) return true;
    const around = element.assignedSlot || element.parentElement || element.getRootNode().host;
    return getComputedStyle(element).display === 'contents' && (!around || drawn(around));
  };
  return roots.slice(1).some((root) => drawn(root.host) && [...root.childNodes].some((node) => (
    node.nodeType === 3 ? says(node.data)
      : node.nodeType === 1 && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) && drawn(node) && says(node.innerText))));
});

// --- checks before input -------------------------------------------------

export function checkTarget() {
  const element = this instanceof Element ? this : this.parentElement;
  if (!element || !element.isConnected) return { refused: 'STALE_REF', reason: 'this element is no longer in the page', next: 'Read the tab again with browser_ax.' };
  if (element.matches(':disabled') || element.closest('[aria-disabled="true"]')) {
    return { refused: 'TARGET_DISABLED', reason: 'this element is disabled', next: 'See what the page needs first: a required field, a checkbox, or finished loading.' };
  }
  return true;
}

export function isThere() {
  return this.isConnected;
}

export function centerTarget() {
  const element = this instanceof Element ? this : this.parentElement;
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
}

// Would a click that lands on `hit` reach this element? 'yes', 'no', 'behind' when the
// element has a gap there, such as a round corner, or, when something inside the element takes the click first, a mark of that something. A card
// has a button of its own that must not be pressed by accident; a tab or a menu entry
// is often filled by its own link, and then that link is the way to use it.
export function reaches(hit) {
  const target = this instanceof Element ? this : this.parentElement;
  const up = (node) => node.assignedSlot || node.parentNode || node.host || null;
  const acts = (node) => node instanceof Element && (node.tagName === 'LABEL' ? Boolean(node.control)
    : node.matches('a[href], button, input, select, textarea, summary, [onclick], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"], [role="treeitem"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'));
  let part = null; // the innermost one: it gets the click first
  for (let node = hit; node; node = up(node)) {
    if (node === target) {
      if (!part) return 'yes';
      // A label and its field are one thing.
      const label = part.labels && [...part.labels].find((item) => target.contains(item));
      const box = (label || part).getBoundingClientRect();
      return [(label || part).tagName, box.x, box.y, box.width, box.height].join(' ');
    }
    if (!part && acts(node) && !(node.tagName === 'LABEL' && node.control === target)) part = node;
  }
  const label = hit instanceof Element ? hit.closest('label') : hit.parentElement && hit.parentElement.closest('label');
  if (label && label.control === target) return 'yes';
  // A picture or a caption inside a button lets the button take the click.
  const button = target.closest('a, button, label, summary, [role="button"], [role="link"], [role="tab"], [role="option"], [onclick]');
  for (let node = target; node; node = up(node)) if (node === hit) return Boolean(button && button.contains(hit) || button === hit) ? 'yes' : 'behind';
  return 'no';
}

// Where the element's own name stands, as a share of its box: an entry of a menu or a
// tree holds links, buttons and other entries, and a person clicks on its name.
// `linked`: only when a link holds the name, since then the space beside it does
// nothing. `bring`: scroll it away from the edges, where pages pin their headers. With a
// `hit`: does a click there land on the name and on nothing else?
export function ownName(name, { linked = false, bring = false } = {}, hit) {
  const target = this instanceof Element ? this : this.parentElement;
  const entry = target.matches('[role="treeitem"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="option"]');
  const holds = 'a[href], label, [role="link"]';
  const other = (node) => (node.matches(holds) ? !entry : node.matches('ul, ol, button, input, select, textarea, summary, [onclick], [aria-hidden="true"], [role="group"], [role="menu"], [role="tree"], [role="listbox"], [role="treeitem"], [role="menuitem"], [role="option"], [role="button"], [role="checkbox"], [role="radio"], [role="switch"]'));
  const plain = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType === 3) return /[\p{L}\p{N}]/u.test(node.data) && plain(name).includes(plain(node.data)) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    return other(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  // The longest piece carries the name; a cross, an arrow or a letter in a circle stands
  // beside it. Of several links the first one is the entry itself.
  let best = null;
  let link = null;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const holder = text.parentElement.closest(holds);
    if (linked && !(holder && target.contains(holder) && (!link || holder === link))) continue;
    if (linked) link = holder;
    const range = document.createRange();
    range.selectNodeContents(text);
    const [box] = range.getClientRects();
    if (box && box.width >= 2 && box.height >= 2 && (!best || plain(text.data).length > plain(best.text.data).length)) best = { text, range };
  }
  if (!best) return hit ? false : null;
  if (hit) {
    if (!best.text.parentElement.contains(hit)) return false;
    for (let node = hit; node && node !== target; node = node.parentNode) if (node instanceof Element && other(node)) return false;
    return true;
  }
  const [first] = best.range.getClientRects();
  if (bring) window.scrollBy({ top: first.y + first.height / 2 - innerHeight / 2, behavior: 'instant' });
  const [now] = best.range.getClientRects();
  const box = target.getBoundingClientRect();
  return [(now.x + now.width / 2 - box.x) / box.width, (now.y + now.height / 2 - box.y) / box.height];
}

// What stands around an element, to recognise its place when the page draws it anew.
export function surroundings() {
  const own = (this.textContent || '').replace(/\s+/g, '');
  for (let node = this.parentElement || this.getRootNode().host; node && node !== document.documentElement; node = node.parentElement || node.getRootNode().host) {
    const text = node.textContent.replace(/\s+/g, '');
    if (text.length > own.length) return text.slice(0, 1000);
  }
  return ''; // nothing to recognise it by
}

// The element of the same kind at `hit`, if what stands around it is unchanged.
export function sameAgain(hit, around) {
  const up = (node) => node.parentElement || node.getRootNode().host;
  for (let node = hit instanceof Element ? hit : up(hit); node; node = up(node)) {
    if (node.tagName !== this.tagName) continue;
    const own = node.textContent.replace(/\s+/g, '');
    let outer = up(node);
    while (outer && outer !== document.documentElement && outer.textContent.replace(/\s+/g, '').length <= own.length) outer = up(outer);
    return around && outer && outer !== document.documentElement && outer.textContent.replace(/\s+/g, '').slice(0, 1000) === around ? node : null;
  }
  return null;
}

// The words of an element and of the block around it, without spaces.
export function lettersAround(row, title) {
  const element = this instanceof Element ? this : this.parentElement;
  const squeezed = (text) => text.replace(/\s+/g, '').toLowerCase();
  const read = (node) => ({
    words: squeezed(node.innerText || node.textContent || '').slice(0, 2000),
    labels: squeezed([...node.querySelectorAll('[alt], [aria-label]')].filter((item) => item.checkVisibility()).flatMap((item) => [item.getAttribute('alt'), item.getAttribute('aria-label')]).filter(Boolean).join('')),
  });
  const inside = (node) => { for (let i = node; i; i = i.assignedSlot || i.parentNode || i.host) if (i === row) return true; return false; };
  return { own: read(element), ...(row && inside(element) ? { row: read(row) } : {}), ...(title ? { title: read(title) } : {}) };
}

// --- typing --------------------------------------------------------------

export function focusForTyping() {
  const element = this instanceof Element ? this : this.parentElement;
  const textual = element.isContentEditable
    || (element.tagName === 'TEXTAREA')
    || (element.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color', 'hidden'].includes(element.type));
  if (!textual) return { refused: 'UNSUPPORTED_INPUT', reason: `<${element.tagName.toLowerCase()}> does not take typed text`, next: 'Click it, or pick the text field from browser_ax.' };
  if (element.readOnly) return { refused: 'TARGET_DISABLED', reason: 'this field is read-only', next: 'Look for an edit button or another way to set the value.' };
  const root = element.getRootNode();
  if (root.activeElement !== element) {
    element.focus({ preventScroll: true });
    // New text goes after what is there, as when a person clicks behind it.
    if (element.isContentEditable) {
      const selection = element.ownerDocument.getSelection();
      selection.selectAllChildren(element);
      selection.collapseToEnd();
    } else { try { element.setSelectionRange(element.value.length, element.value.length); } catch { /* number and e-mail fields have no caret to set */ } }
  }
  return element.tagName === 'INPUT' ? 'line' : element.isContentEditable ? 'rich' : 'text';
}

export function hasFocus() {
  const element = this instanceof Element ? this : this.parentElement;
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  if (active && (active === element || active.contains(element) || element.contains(active))) return true;
  // From outside a closed component only the component itself seems to be focused.
  const inside = element.getRootNode().activeElement;
  if (inside && (inside === element || element.contains(inside))) return true;
  return { refused: 'NOT_FOCUSED', reason: 'the page moved the focus to another element', next: 'A dialog in the page may hold the focus. Read the tab again with browser_ax.' };
}

// What has the focus: used when the agent types without naming a field.
export function focusedEditable() {
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  if (!active || active === document.body) return 'none';
  if (active.tagName === 'IFRAME') return 'frame';
  const typed = active.isContentEditable || active.tagName === 'TEXTAREA'
    || (active.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(active.type));
  return !typed || active.readOnly || active.disabled ? 'other' : active.tagName === 'INPUT' ? 'line' : active.isContentEditable ? 'rich' : 'text';
}

export function focusedFrameElement() {
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

export function selectAllText() {
  const element = this instanceof Element ? this : this.parentElement;
  if (typeof element.select === 'function') { element.select(); return; }
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = element.ownerDocument.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// --- form fields ---------------------------------------------------------

export function describeField() {
  const element = this instanceof Element ? this : this.parentElement;
  const role = element.getAttribute('role') || '';
  const tag = element.tagName;
  const readOnly = element.readOnly || element.getAttribute('aria-readonly') === 'true';
  if (tag === 'SELECT') return { kind: 'select' };
  if (tag === 'INPUT' && (element.type === 'checkbox' || element.type === 'radio')) return { kind: 'toggle', radio: element.type === 'radio', checked: element.checked };
  if (['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio'].includes(role)) return { kind: 'toggle', aria: true, radio: role.includes('radio'), checked: element.getAttribute('aria-checked') === 'true' };
  if (readOnly) return { refused: 'TARGET_DISABLED', reason: 'this field is read-only', next: 'Look for an edit button or another way to set the value.' };
  if (tag === 'INPUT') {
    if (element.type === 'file') return { refused: 'UNSUPPORTED_INPUT', reason: 'this is a file field', next: 'Use browser_upload.' };
    if (['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(element.type)) return { kind: 'typed-value', type: element.type };
    if (['button', 'submit', 'reset', 'image', 'hidden'].includes(element.type)) return { refused: 'UNSUPPORTED_INPUT', reason: 'this is a button, not a field', next: 'Use browser_click.' };
    return { kind: 'text' };
  }
  if (tag === 'TEXTAREA' || element.isContentEditable) return { kind: 'text' };
  const inner = element.querySelector('input:not([type=hidden]), textarea, select, [contenteditable=""], [contenteditable="true"]');
  return {
    refused: 'UNSUPPORTED_INPUT', reason: `<${tag.toLowerCase()}${role ? ` role="${role}"` : ''}> is not a form field`,
    next: inner ? 'It contains a field: pick that one from browser_ax.' : 'Click it and choose from what opens.',
  };
}

export function fieldValue() {
  const element = this instanceof Element ? this : this.parentElement;
  if (element.type === 'password') return '•'.repeat(element.value.length); // it may be one the browser filled in
  if (element.tagName === 'SELECT') return [...element.selectedOptions].map((option) => option.label || option.text).join(', ');
  if ('value' in element && typeof element.value === 'string') return element.value;
  return (element.innerText || element.textContent || '').replace(/\u200b/g, '').replace(/\n$/, '');
}

export function holdsValue(value) {
  return this.value === value;
}

export function toggleState() {
  const element = this instanceof Element ? this : this.parentElement;
  return 'checked' in element && typeof element.checked === 'boolean' ? element.checked : element.getAttribute('aria-checked') === 'true';
}

// A search field that has not opened its list of suggestions yet.
export function listClosed() {
  return this.getAttribute && this.getAttribute('role') === 'combobox' && this.getAttribute('aria-expanded') === 'false';
}

// A real click activation: frameworks listen to it, unlike an assigned `checked`.
export function clickElement() {
  (this instanceof Element ? this : this.parentElement).click();
}

export function setTypedValue(value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const before = this.value;
  setter.call(this, value);
  if (this.value !== value && !(this.type === 'range' && Number(this.value) === Number(value)) && !(this.type === 'color' && this.value === value.toLowerCase())) {
    const kept = this.value;
    setter.call(this, before);
    const formats = { date: '2026-12-31', time: '14:30', 'datetime-local': '2026-12-31T14:30', month: '2026-12', week: '2026-W52', color: '#ff8800', range: `a number from ${this.min || 0} to ${this.max || 100}` };
    return { refused: 'VALUE_NOT_APPLIED', reason: `a ${this.type} field does not take ${JSON.stringify(value)}${kept ? ` (it would become ${kept})` : ''}`, next: `Use this format: ${formats[this.type]}.` };
  }
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

export const chooseOptions = withWords(function chooseOptions({ has }, wanted) {
  const plain = (text) => String(text).replace(/\s+/g, ' ').trim().toLowerCase();
  const options = [...this.options];
  const chosen = [];
  for (const want of wanted) {
    // What the user sees counts before the hidden value: a list "0, 1, 2" may have
    // the values 1, 2, 3.
    const same = options.filter((option) => plain(option.label || option.text) === plain(want));
    const exact = same.length ? same : options.filter((option) => option.value === want);
    // "Male" is not "Female", and "Room 1" not "Room 12".
    const near = options.filter((option) => has(option.label || option.text, want));
    const hit = exact[0] || (plain(want) && near.length === 1 ? near[0] : null);
    if (!hit || hit.disabled) {
      const names = options.filter((option) => !option.disabled).map((option) => (option.label || option.text).replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean).map((name) => JSON.stringify(name));
      return { refused: 'VALUE_NOT_APPLIED', reason: hit ? `the option ${JSON.stringify(want)} is disabled` : `there is no option ${JSON.stringify(want)}`, next: `Options on the page: ${names.slice(0, 40).join(', ')}${names.length > 40 ? ` and ${names.length - 40} more` : ''}` };
    }
    chosen.push(hit);
  }
  if (!this.multiple && chosen.length !== 1) return { refused: 'VALUE_NOT_APPLIED', reason: 'this list takes exactly one option', next: 'Pass one value.' };
  for (const option of options) if (this.multiple || chosen.includes(option)) option.selected = chosen.includes(option);
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
});

export function hasOptionValue(value) {
  return [...this.selectedOptions].some((option) => option.value === value);
}

export function isFileField() {
  return this instanceof HTMLInputElement && this.type === 'file';
}

export function checkFileField() {
  const field = this instanceof HTMLInputElement && this.type === 'file' ? this : null;
  if (!field) return { refused: 'UNSUPPORTED_INPUT', reason: 'this element is not a file field', next: 'Pick the file field itself from browser_ax; it can be hidden behind a button, then use mode "full".' };
  if (field.disabled) return { refused: 'TARGET_DISABLED', reason: 'this file field is disabled' };
  return { multiple: field.multiple, accept: field.accept };
}

export function fileNames() {
  return [...this.files].map((file) => file.name);
}

// The file fields of a page, also those hidden behind a button.
export function fileFields() {
  return [...document.querySelectorAll('input[type=file]:not(:disabled)')].map((field) => ({ multiple: field.multiple, name: field.getAttribute('aria-label') || (field.labels && field.labels[0] ? field.labels[0].innerText.trim() : '') || field.name || field.id }));
}

export function onlyFileField() {
  return document.querySelector('input[type=file]:not(:disabled)');
}

// True once the document has been painted. A page without anything to paint would
// never say so, hence the limit.
export function painted() {
  return new Promise((resolve) => {
    const until = performance.now() + 1500;
    const look = () => { if (performance.getEntriesByType('paint').length || performance.now() > until) resolve(true); else requestAnimationFrame(look); };
    look();
    setTimeout(() => resolve(true), 1600);
  });
}

// Two frames: observers of the page report after the first one.
export function framesDrawn() {
  return new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); setTimeout(resolve, 3000); });
}

// --- scrolling -----------------------------------------------------------

// `amount`: a part of the visible height, or { pixels }.
export function scrollPage(to, amount) {
  const scrollable = (element) => {
    if (!element) return null;
    const style = getComputedStyle(element);
    return /auto|scroll|overlay/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 4 ? element : null;
  };
  const page = document.scrollingElement || document.documentElement;
  let area = null;
  if (this instanceof Node) {
    for (let node = this instanceof Element ? this : this.parentElement; node && !area; node = node.parentElement || (node.getRootNode && node.getRootNode().host)) area = scrollable(node);
  } else if (page.scrollHeight <= page.clientHeight + 4) {
    // Many apps scroll one inner pane and never the page: take the largest one.
    let size = 0;
    for (const element of document.querySelectorAll('main, div, section, ul, article, aside')) {
      const box = element.clientWidth * element.clientHeight;
      if (box > size && scrollable(element)) { area = element; size = box; }
    }
  }
  area = area || page;
  const before = area.scrollTop;
  const top = to === 'top' ? 0 : to === 'bottom' ? area.scrollHeight : before + (to === 'up' ? -1 : 1) * (amount.pixels ?? amount * area.clientHeight * 0.9);
  area.scrollTo({ top, behavior: 'instant' });
  return { moved: Math.round(area.scrollTop - before), top: Math.round(area.scrollTop), height: area.scrollHeight, view: area.clientHeight, inner: area !== page };
}


export function validSelector(selector) {
  try { document.querySelector(selector); return true; } catch { return false; }
}
