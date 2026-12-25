// The fields of a page and what the user put into them: which field of the new version is the
// same one, and how a value gets in so that the page notices. Runs inside the page, with
// keeper.js.
//
// A value goes to the same field or nowhere. A field is what it is called (id, name) together with
// the words around it, for agents number their fields anew when they put one in between.

const WORDS_MAX = 300;  // more than that says nothing about one field
const CROWD = 40;       // a box with more children than this holds many fields
const FIELDS = 'input,textarea,select,[contenteditable]';
const ITEM = 'li,tr,dd,p,fieldset,[role=row],[role=listitem]';

export function createFields(win) {
  const doc = win.document;
  const isEditor = (e) => e.isContentEditable && !e.parentElement?.isContentEditable;
  const isTick = (e) => /^(radio|checkbox)$/.test(e.type);
  const valueOf = (e) => (isTick(e) ? e.checked : e.tagName === 'SELECT' ? [...e.options].filter((one) => one.selected).map((one) => one.value) : isEditor(e) ? e.innerHTML : e.value);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // The field an event came from; passwords, files and buttons are none.
  function fieldOf(target) {
    if (!target || !target.matches) return null;
    if (target.matches('input,textarea,select')) return /^(password|file|hidden|submit|button|reset|image)$/.test(target.type) ? null : target;
    let editor = target.isContentEditable ? target : null;
    while (editor && editor.parentElement?.isContentEditable) editor = editor.parentElement;
    return editor;
  }

  const short = (text) => { let sum = 5381; for (let i = 0; i < text.length; i += 1) sum = (sum * 33 + text.charCodeAt(i)) | 0; return sum; };

  // Fields the user touched -> what they were before that. A slider may write its value into its
  // label, and a list may be drawn anew after every tick.
  const touched = new Map();

  function all() {
    const said = new Map();
    // Without numbers: "Speed 50" and "Speed 82" is one field.
    const words = (e) => { if (!said.has(e)) said.set(e, e.textContent.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()); return said.get(e); };
    const labels = new Map([...doc.querySelectorAll('label[for]')].map((one) => [one.htmlFor, words(one).slice(0, WORDS_MAX)]));
    // Only this field in there, or only the choices of the same question.
    const alike = (box, e) => [...box.querySelectorAll(FIELDS)].every((one) => one === e || (one.type === 'radio' && one.name === e.name));
    const around = (e) => {
      const label = e.closest('label');
      const own = label ? words(label).slice(0, WORDS_MAX) : labels.get(e.id) || '';
      // "yes" says nothing without its question, and a bare field nothing without its row. But the
      // words of the whole list would change with every line that is added to it.
      let more = '';
      for (let up = (label || e).parentElement, i = 0; up && up !== doc.body && i < 5 && up.childElementCount <= CROWD; up = up.parentElement, i += 1) {
        const text = words(up); const item = up.matches(ITEM);
        if (text.length > WORDS_MAX || (own && !item && !alike(up, e))) break;
        if (text && text !== own) more = text;
        if (more || item) break;
      }
      return [e.getAttribute('aria-label') || e.getAttribute('placeholder') || '', own, more].join('|');
    };
    const groups = new Map(); const calls = new Map(); const places = new Map();
    const add = (map, key, one) => { if (!map.has(key)) map.set(key, []); map.get(key).push(one); return map.get(key); };
    const list = [...doc.querySelectorAll(FIELDS)].filter((e) => fieldOf(e) === e).map((e) => {
      const kind = [e.tagName, e.type || '', isTick(e) ? e.getAttribute('value') || '' : ''].join('|');
      const one = { e, kind, call: `${kind}|${e.id}|${e.getAttribute('name') || ''}`, around: touched.get(e)?.around ?? around(e), called: Boolean(e.id || e.getAttribute('name')) };
      one.group = add(groups, `${one.call}|${one.around}`, one);
      one.calls = add(calls, one.call, one);
      one.places = add(places, `${kind}|${one.around}`, one);
      return one;
    });
    return { list, groups, calls, places };
  }
  const nameOf = (one) => ({ kind: one.kind, call: one.called && one.calls.length === 1 ? one.call : '', full: `${one.call}|${one.around}`, around: one.around, order: one.group.indexOf(one), count: one.group.length, alone: one.places.length === 1 });

  // The field of this name in the page as it is now, or null.
  function finder(known = []) {
    const { groups, calls, places } = all();
    const before = new Set(known);
    return (name) => {
      const group = groups.get(name.full);
      if (group && group.length === name.count) return group[name.order].e;
      // Called otherwise now, but the words are the same, and there is one of it.
      const place = places.get(`${name.kind}|${name.around}`);
      if (place) return name.alone && place.length === 1 && /\p{L}{2}/u.test(name.around) ? place[0].e : null;
      // Called the same, and the words are new: not those that stood at another field before.
      const call = name.call && calls.get(name.call);
      return call && call.length === 1 && !before.has(short(call[0].around)) ? call[0].e : null;
    };
  }

  // Before the page hears of it. `done`: the change has happened.
  function touch(e, done) {
    if (!touched.has(e)) touched.set(e, { ...nameOf(all().list.find((one) => one.e === e)), first: isTick(e) ? null : valueOf(e) });
    if (done) touched.get(e).last = valueOf(e);
  }

  // [name with value and first] of everything the user touched.
  function save() {
    if (!touched.size) return [];
    let now = all();
    const lost = [];
    for (const [e, name] of [...touched]) {
      if (e.isConnected) continue;
      touched.delete(e);
      const group = now.groups.get(name.full); // drawn anew
      const next = group && group.length === name.count && !touched.has(group[name.order].e) ? group[name.order].e : null;
      if (next) touched.set(next, { ...name, last: valueOf(next) }); else if (name.last !== undefined) lost.push({ ...name, value: name.last });
    }
    now = all();
    return [...now.list.filter(({ e }) => touched.has(e)).map((one) => ({ ...nameOf(one), value: valueOf(one.e), first: touched.get(one.e).first })), ...lost]
      // Of a radio group only the pressed one says anything.
      .filter(({ kind, value }) => value !== false || !kind.startsWith('INPUT|radio'));
  }
  // The words around all fields, for finder() in the next version.
  const known = () => (touched.size ? [...new Set(all().list.map((one) => short(one.around)))] : []);

  // The page may count, filter or show something by its fields. It hears only of what changed.
  // Returns true when the new version brings a text of its own there.
  function put(e, { value, first }) {
    touch(e);
    const now = valueOf(e);
    if (same(now, value)) return false;
    if (isTick(e)) { if (e.disabled) e.checked = value; else e.click(); return false; } // frameworks listen to the press
    if (e.tagName === 'SELECT') {
      const there = [...e.options].filter((one) => value.includes(one.value));
      if (!there.length) return false;
      for (const one of e.options) one.selected = there.includes(one);
    } else if (isEditor(e)) e.innerHTML = value;
    // Past the property that frameworks lay over it, or they take the value for known.
    else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, value);
    for (const type of ['input', 'change']) e.dispatchEvent(new win.Event(type, { bubbles: true }));
    touched.get(e).last = value;
    return typeof first === 'string' && now !== first;
  }

  function focused() {
    const e = fieldOf(doc.activeElement);
    return e ? { ...nameOf(all().list.find((one) => one.e === e)), from: e.selectionStart ?? null, to: e.selectionEnd ?? null } : null;
  }
  // Later than the rest: nothing in a page that is still hidden can take the focus.
  function focus(name, tries = 50) {
    const e = finder()(name);
    if (!e) return;
    e.focus({ preventScroll: true });
    if (doc.activeElement !== e) { if (tries) win.setTimeout(() => focus(name, tries - 1), 30); return; }
    if (isEditor(e)) { const range = doc.createRange(); range.selectNodeContents(e); range.collapse(false); win.getSelection().removeAllRanges(); win.getSelection().addRange(range); return; }
    try { e.setSelectionRange(name.from, name.to); } catch { /* not a text field */ }
  }
  return { fieldOf, isTick, touch, save, known, finder, put, focused, focus };
}
