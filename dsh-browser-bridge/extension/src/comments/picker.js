// Runs in the page after a press on the button of the extension: shows what the mouse is
// over, takes a click, asks for a comment. A second press on the button ends it.
//
// Everything lives in a closed shadow tree in the world of the extension: the page can
// neither read the comment nor change the box, and its styles do not reach it.
(() => {
  const KEY = '__dshBridgeComments';
  if (window[KEY]) { window[KEY](); return; }

  const RU = /^ru\b/i.test(navigator.language);
  const T = RU
    ? { hint: 'Нажмите на место, к которому есть замечание', done: 'Готово', what: 'Что здесь не так или что нужно сделать?', add: 'Добавить', cancel: 'Отмена', added: (n) => `Добавлено: ${n}. Замечания ждут у поля ввода в DSH`, failed: 'Не сохранилось. Обновите страницу и попробуйте ещё раз' }
    : { hint: 'Click the place you want to comment on', done: 'Done', what: 'What is wrong here, or what should be done?', add: 'Add', cancel: 'Cancel', added: (n) => `Added: ${n}. They wait at the message box in DSH`, failed: 'It was not saved. Reload the page and try again' };

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    *{box-sizing:border-box;font:14px/1.4 system-ui,sans-serif}
    #box{position:fixed;border:2px solid #4d6bfe;border-radius:4px;background:#4d6bfe1f;pointer-events:none;display:none}
    #tag{position:fixed;padding:2px 7px;border-radius:4px;background:#4d6bfe;color:#fff;font-size:12px;max-width:340px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;display:none}
    #bar,#card{position:fixed;pointer-events:auto;background:#fff;color:#1b1e28;border:1px solid #d5d9e4;border-radius:10px;box-shadow:0 8px 28px #0000002e}
    #bar{top:14px;left:50%;transform:translateX(-50%);width:max-content;display:flex;gap:12px;align-items:center;padding:8px 8px 8px 14px;max-width:calc(100vw - 24px)}
    #card{display:none;width:320px;padding:10px}
    textarea{display:block;width:100%;height:76px;resize:vertical;border:1px solid #c3c9d8;border-radius:6px;padding:7px 8px;background:#fff;color:inherit;outline-color:#4d6bfe}
    #row{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
    button{border:1px solid #c3c9d8;border-radius:6px;background:#fff;color:inherit;padding:5px 12px;cursor:pointer}
    button.main{background:#4d6bfe;border-color:#4d6bfe;color:#fff}
    @media(prefers-color-scheme:dark){#bar,#card,textarea,button{background:#23262f;color:#eceef4;border-color:#454b5c}button.main{background:#4d6bfe;border-color:#4d6bfe}}
  </style><div id=box></div><div id=tag></div>
  <div id=bar role=status><span id=say></span><button id=done></button></div>
  <div id=card role=dialog><textarea id=note></textarea><div id=row><button id=cancel></button><button id=add class=main></button></div></div>`;
  const $ = (id) => root.getElementById(id);
  $('say').textContent = T.hint; $('done').textContent = T.done; $('note').placeholder = T.what; $('note').setAttribute('aria-label', T.what); $('add').textContent = T.add; $('cancel').textContent = T.cancel;
  // A modal dialog makes everything outside of it dead, this box too.
  const home = () => [...document.querySelectorAll('dialog:modal')].pop() || document.documentElement;
  home().append(host);

  let chosen = null; let over = null; let count = 0;
  // The extension knows by this port that the picker is open and whether something is written.
  const port = chrome.runtime.connect({ name: 'comments' });
  port.onDisconnect.addListener(() => end());
  let writing = false;
  const tell = () => { const now = Boolean(chosen && $('note').value.trim()); if (now !== writing) { writing = now; port.postMessage({ writing }); } };

  const plain = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const CONTROL = 'button,a[href],input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[contenteditable=true]';
  const at = (x, y) => {
    let element = document.elementFromPoint(x, y);
    while (element && element.shadowRoot && element !== host) { const inner = element.shadowRoot.elementFromPoint(x, y); if (!inner || inner === element) break; element = inner; }
    return element && element !== host ? element.closest(CONTROL) || element : null;
  };
  const ROLES = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'image', SUMMARY: 'button', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading' };
  const roleOf = (e) => e.getAttribute('role') || (e.tagName === 'INPUT' ? { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider' }[e.type] || 'textbox' : ROLES[e.tagName] || '');
  const nameOf = (e) => plain(e.getAttribute('aria-label')
    || (e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.innerText).join(' ')
    || [...(e.labels || [])].map((label) => label.innerText).join(' ')
    || (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName) ? e.placeholder || (['submit', 'button', 'reset'].includes(e.type) ? e.value : '') : e.alt || e.innerText)
    || e.title).slice(0, 80);
  const rowOf = (e) => { const row = e.parentElement?.closest('li,tr,[role=row],[role=listitem],article,section,fieldset'); return row ? plain(plain(row.innerText).replace(plain(e.innerText) || nameOf(e), '')).slice(0, 120) : ''; };
  const selectorOf = (e) => {
    const parts = [];
    for (let node = e; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) { parts.unshift(`#${node.id}`); break; }
      const twins = node.parentElement ? [...node.parentElement.children].filter((one) => one.tagName === node.tagName) : [];
      parts.unshift(node.tagName.toLowerCase() + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ''));
    }
    return parts.join(' > ');
  };
  const isField = (e) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName) || e.isContentEditable;

  function outline(element) {
    const shown = Boolean(element);
    for (const id of ['box', 'tag']) $(id).style.display = shown ? 'block' : 'none';
    if (!shown) return;
    const r = element.getBoundingClientRect();
    Object.assign($('box').style, { left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    $('tag').textContent = [roleOf(element) || element.tagName.toLowerCase(), isField(element) ? nameOf(element) : plain(nameOf(element)).slice(0, 50)].filter(Boolean).join(' · ');
    Object.assign($('tag').style, { left: `${Math.max(4, r.left)}px`, top: `${r.top > 28 ? r.top - 26 : Math.min(r.bottom + 4, innerHeight - 26)}px` });
  }
  function ask(element) {
    chosen = element; outline(element);
    const r = element.getBoundingClientRect();
    const card = $('card'); card.style.display = 'block'; $('note').value = '';
    const height = card.offsetHeight; const below = r.bottom + 10;
    Object.assign(card.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 330))}px`, top: `${below + height < innerHeight ? below : Math.max(8, Math.min(r.top - height - 10, innerHeight - height - 8))}px` });
    $('note').focus();
  }
  function dismiss() { chosen = null; tell(); $('card').style.display = 'none'; outline(null); }
  async function add() {
    const note = $('note').value.trim();
    if (!note || !chosen) { $('note').focus(); return; }
    const e = chosen; const r = e.getBoundingClientRect(); const row = rowOf(e);
    const comment = {
      note, target: { role: roleOf(e), name: nameOf(e), ...(row ? { row } : {}) }, tag: e.tagName.toLowerCase(), idAttr: e.id, classes: typeof e.className === 'string' ? e.className : '',
      selector: selectorOf(e), text: isField(e) ? '' : plain(e.innerText).slice(0, 300), rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
    let saved = null;
    try { saved = await chrome.runtime.sendMessage({ comment }); } catch { /* the extension was reloaded under the page */ }
    if (saved && saved.ok) { count += 1; dismiss(); $('say').textContent = T.added(count); } else $('say').textContent = T.failed;
  }

  // The page must not take part in the clicks and keys of the picker.
  const inside = (event) => event.composedPath()[0] === host || event.target === host;
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const listeners = {
    mousemove: (event) => { if (chosen) return; over = inside(event) ? null : at(event.clientX, event.clientY); outline(over); },
    click: (event) => { if (inside(event)) return; stop(event); if (!chosen) { const element = at(event.clientX, event.clientY); if (element) ask(element); } },
    scroll: () => { outline(chosen || null); },
    input: () => { tell(); },
    // The user went on to DSH: a picker left behind would swallow the next click here.
    blur: (event) => { if (event.target === window && !writing) end(); },
    keydown: (event) => {
      if (event.key === 'Escape') { stop(event); if (chosen) dismiss(); else end(); return; }
      if (!inside(event)) return;
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && root.activeElement === $('note')) { stop(event); add(); return; }
      event.stopImmediatePropagation();
    },
  };
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick', 'contextmenu', 'dblclick', 'touchstart', 'touchend']) listeners[type] = (event) => { if (!inside(event)) stop(event); };
  for (const type of ['keyup', 'keypress']) listeners[type] = (event) => { if (inside(event)) event.stopImmediatePropagation(); };
  function end() { for (const [type, fn] of Object.entries(listeners)) removeEventListener(type, fn, true); host.remove(); delete window[KEY]; try { port.disconnect(); } catch { /* gone already */ } }
  for (const [type, fn] of Object.entries(listeners)) addEventListener(type, fn, { capture: true, passive: false });
  $('done').onclick = end; $('cancel').onclick = dismiss; $('add').onclick = add;
  window[KEY] = end;
})();
