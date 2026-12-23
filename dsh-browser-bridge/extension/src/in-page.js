// Functions that run inside the page. Each one is sent as source text, so it must
// not use anything from this module or from the extension.

// --- reading -------------------------------------------------------------

// Text inside web components is not part of innerText, so pages that use them are
// walked node by node in the order they are drawn.
export function readText(limit, offset) {
  const start = this instanceof Element ? this : document.body || document.documentElement;
  const components = (root) => [...root.querySelectorAll('*')].some((element) => element.shadowRoot);
  let raw = '';
  if (start && !(start.shadowRoot || components(start))) raw = start.innerText || start.textContent || '';
  else if (start) {
    const parts = [];
    const visit = (node) => {
      if (node.nodeType === 3) { parts.push(node.data.replace(/\s+/g, ' ')); return; }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(node.tagName) || !node.checkVisibility({ visibilityProperty: true })) return;
        if (node.tagName === 'BR') { parts.push('\n'); return; }
      }
      const block = node.nodeType === 1 && !/^(inline|contents)/.test(getComputedStyle(node).display);
      if (block) parts.push('\n');
      const inside = node.shadowRoot ? node.shadowRoot.childNodes : node.tagName === 'SLOT' && node.assignedNodes().length ? node.assignedNodes() : node.childNodes;
      for (const child of inside) visit(child);
      if (block) parts.push('\n');
    };
    visit(start);
    raw = parts.join('');
  }
  const text = raw.replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: text.slice(offset, offset + limit), total: text.length };
}

export function matches(want) {
  const plain = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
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
    return found.some((element) => visible(element) && (!want.text || plain(element.innerText || element.value).includes(plain(want.text))));
  }
  const wanted = plain(want.text);
  if (plain(document.body && document.body.innerText).includes(wanted)) return true;
  return roots.slice(1).some((root) => [...root.children].some((element) => plain(element.innerText).includes(wanted)));
}

// --- checks before input -------------------------------------------------

export function checkTarget() {
  const element = this instanceof Element ? this : this.parentElement;
  if (!element || !element.isConnected) return { refused: 'STALE_REF', reason: 'this element is no longer in the page', next: 'Read the tab again with browser_ax.' };
  if (element.matches(':disabled') || element.closest('[aria-disabled="true"]')) {
    return { refused: 'TARGET_DISABLED', reason: 'this element is disabled', next: 'See what the page needs first: a required field, a checkbox, or finished loading.' };
  }
  return true;
}

export function centerTarget() {
  const element = this instanceof Element ? this : this.parentElement;
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
}

// Would a click that lands on `hit` reach this element, and nothing else first?
export function reaches(hit) {
  const target = this instanceof Element ? this : this.parentElement;
  const up = (node) => node.assignedSlot || node.parentNode || node.host || null;
  const acts = (node) => node instanceof Element && node.matches('a[href], button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [onclick]');
  for (let node = hit; node; node = up(node)) {
    if (node === target) return true;
    // A card can hold a button of its own, which would take the click.
    if (acts(node) && !(node.tagName === 'LABEL' && node.control === target)) return false;
  }
  const label = hit instanceof Element ? hit.closest('label') : hit.parentElement && hit.parentElement.closest('label');
  if (label && label.control === target) return true;
  // A picture or a caption inside a button lets the button take the click.
  const button = target.closest('a, button, label, summary, [role="button"], [role="link"], [role="tab"], [role="option"], [onclick]');
  for (let node = target; node; node = up(node)) if (node === hit) return Boolean(button && button.contains(hit) || button === hit);
  return false;
}

// The words of an element without spaces, to recognise it again.
export function lettersOf() {
  const element = this instanceof Element ? this : this.parentElement;
  return (element.innerText || element.textContent || '').replace(/\s+/g, '').toLowerCase().slice(0, 400);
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
  return element.tagName === 'INPUT' ? 'line' : 'text';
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
  return !typed || active.readOnly || active.disabled ? 'other' : active.tagName === 'INPUT' ? 'line' : 'text';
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

export function chooseOptions(wanted) {
  const plain = (text) => String(text).replace(/\s+/g, ' ').trim().toLowerCase();
  const options = [...this.options];
  const chosen = [];
  for (const want of wanted) {
    // What the user sees counts before the hidden value: a list "0, 1, 2" may have
    // the values 1, 2, 3.
    const same = options.filter((option) => plain(option.label || option.text) === plain(want));
    const exact = same.length ? same : options.filter((option) => option.value === want);
    // "Male" is not "Female": a part counts only as the beginning of a word.
    const near = options.filter((option) => ` ${plain(option.label || option.text)}`.includes(` ${plain(want)}`));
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
}

export function hasOptionValue(value) {
  return [...this.selectedOptions].some((option) => option.value === value);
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

// Two frames: observers of the page report after the first one.
export function framesDrawn() {
  return new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); setTimeout(resolve, 3000); });
}

// --- scrolling -----------------------------------------------------------

export function scrollPage(to, pages) {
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
  const top = to === 'top' ? 0 : to === 'bottom' ? area.scrollHeight : before + (to === 'up' ? -1 : 1) * pages * area.clientHeight * 0.9;
  area.scrollTo({ top, behavior: 'instant' });
  return { moved: Math.round(area.scrollTop - before), top: Math.round(area.scrollTop), height: area.scrollHeight, view: area.clientHeight, inner: area !== page };
}


export function validSelector(selector) {
  try { document.querySelector(selector); return true; } catch { return false; }
}
