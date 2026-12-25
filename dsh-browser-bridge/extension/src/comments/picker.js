// Runs in the page after a press on the button of the extension: shows what the mouse is
// over, takes a click, asks for a comment. A second press on the button ends it.
//
// Everything is drawn in a closed shadow tree and runs in the world of the extension, so the
// page cannot reach the box. Three things still pass that border, and the code below deals
// with them: events travel through the page, the focus is shared with it, and the editing
// commands of the page (document.execCommand) work in whatever field has the focus. What a
// page can still find out is in NOTES.md.
(() => {
  const KEY = '__dshBridgeComments';
  if (window[KEY]) { window[KEY](); return; }

  const RU = /^ru\b/i.test(navigator.language);
  const T = RU
    ? { hint: 'Нажмите на место, о котором хотите написать', done: 'Готово', what: 'Что здесь не так или что нужно сделать?', add: 'Добавить', cancel: 'Отмена', drop: 'Убрать снимок', added: (n) => `Добавлено: ${n}. Ждут у поля ввода в DSH`, elsewhere: (n) => `Добавлено: ${n}. DSH сейчас работает с другим профилем Chrome; они останутся здесь, пока тот открыт`, failed: 'Не сохранилось. Скопируйте текст, обновите страницу и попробуйте ещё раз' }
    : { hint: 'Click the place you want to comment on', done: 'Done', what: 'What is wrong here, or what should be done?', add: 'Add', cancel: 'Cancel', drop: 'Remove the picture', added: (n) => `Added: ${n}. They wait at the message box in DSH`, elsewhere: (n) => `Added: ${n}. DSH works with another Chrome profile now; they stay here until that one is closed`, failed: 'It was not saved. Copy your words, reload the page and try again' };

  const host = document.createElement('div');
  host.id = `dsh-${Math.random().toString(36).slice(2)}`; // the extension finds the box by it
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  host.popover = 'manual'; // menus and dialogs of many sites lie above every z-index
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    @media print{:host{display:none!important}}
    *{box-sizing:border-box;font:14px/1.4 system-ui,sans-serif}
    #plates{position:fixed;inset:0;pointer-events:auto;display:none}
    #box{position:fixed;border:2px solid #4d6bfe;border-radius:4px;background:#4d6bfe1f;pointer-events:none;display:none}
    #tag{position:fixed;padding:2px 7px;border-radius:4px;background:#4d6bfe;color:#fff;font-size:12px;max-width:340px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;display:none}
    #bar,#card{position:fixed;pointer-events:auto;background:#fff;color:#1b1e28;border:1px solid #d5d9e4;border-radius:10px;box-shadow:0 8px 28px #0000002e}
    #bar{top:14px;left:50%;transform:translateX(-50%);width:max-content;display:flex;gap:12px;align-items:center;padding:8px 8px 8px 14px;max-width:calc(100vw - 24px)}
    #card{display:none;width:320px;margin:0;padding:10px}
    #card::backdrop{background:none}
    textarea{display:block;width:100%;height:76px;resize:vertical;border:1px solid #c3c9d8;border-radius:6px;padding:7px 8px;background:#fff;color:inherit;outline-color:#4d6bfe}
    #shot{display:none;position:relative;width:fit-content;margin-top:8px}
    #shot canvas{display:block;max-width:100%;max-height:130px;border:1px solid #d5d9e4;border-radius:6px}
    #drop{position:absolute;top:5px;right:5px;padding:0;width:22px;height:22px;line-height:20px;font-size:12px}
    #row{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
    button{border:1px solid #c3c9d8;border-radius:6px;background:#fff;color:inherit;padding:5px 12px;cursor:pointer}
    button.main{background:#4d6bfe;border-color:#4d6bfe;color:#fff}
    @media(prefers-color-scheme:dark){#bar,#card,textarea,button{background:#23262f;color:#eceef4;border-color:#454b5c}button.main{background:#4d6bfe;border-color:#4d6bfe}}
  </style><div id=plates></div><div id=box></div><div id=tag></div>
  <div id=bar role=status><span id=say></span><button id=done></button></div>
  <dialog id=card><textarea id=note maxlength=4000></textarea><div id=shot><canvas id=picture></canvas><button id=drop>✕</button></div><div id=row><button id=cancel></button><button id=add class=main></button></div></dialog>`;
  const $ = (id) => root.getElementById(id);
  const note = $('note'); const card = $('card');
  $('say').textContent = T.hint; $('done').textContent = T.done; note.placeholder = T.what; note.setAttribute('aria-label', T.what); $('add').textContent = T.add; $('cancel').textContent = T.cancel; $('drop').title = T.drop; $('drop').setAttribute('aria-label', T.drop);

  // --- the state: choosing a place, writing about it, sending ---

  let chosen = null;   // { element, place, before, picture, frames, dropped } while the user writes; before had the focus
  let words = '';      // what the user wrote
  let sending = false; // a comment is on its way once
  let count = 0;

  // --- where the box stands ---

  // The document and the open shadow trees in it: many sites keep dialogs and frames there.
  const treesIn = (scope, rootOf = (e) => e.shadowRoot) => [scope, ...[...scope.querySelectorAll('*')].flatMap((e) => { const inner = rootOf(e); return inner ? treesIn(inner, rootOf) : []; })];
  let trees = treesIn(document);
  const everywhere = (...selectors) => trees.flatMap((tree) => selectors.flatMap((selector) => [...tree.querySelectorAll(selector)]));

  // The picker takes every press on the page, so it lives only as long as its box is there and
  // can be used. A modal dialog makes everything outside of it dead, so the box has to stand in
  // the one on top. The page may close that dialog, open another, or throw the box away.
  const alive = () => { const r = $('bar').getBoundingClientRect(); return host.checkVisibility() && root.contains(root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); };
  function settle() {
    if (alive()) return;
    for (const home of [...everywhere('dialog:modal').reverse(), document.documentElement]) {
      home.append(host);
      host.showPopover();
      if (alive()) break;
    }
    if (!host.checkVisibility()) end();
    else if (chosen) write();
  }

  // A press inside a frame never comes to this window. While the user chooses, a plate lies
  // over the frames, and only there, so that the wheel still scrolls the lists of the page.
  const FRAMES = ['iframe', 'frame', 'object', 'embed']; // one by one Chrome finds them ten times faster
  let frames = [];
  function cover() {
    const shape = chosen ? '' : frames.map((frame) => { const r = frame.getBoundingClientRect(); return `M${r.left} ${r.top}H${r.right}V${r.bottom}H${r.left}Z`; }).join('');
    $('plates').style.clipPath = shape && `path("${shape}")`;
    $('plates').style.display = shape ? 'block' : 'none';
  }

  function tick() {
    frames = everywhere(...FRAMES).filter((frame) => frame.checkVisibility({ visibilityProperty: true }) && getComputedStyle(frame).pointerEvents !== 'none');
    settle();
    cover();
    if (!window[KEY]) return;
    takeBack();
    // When the extension is reloaded, the news that the port is closed may never come here.
    if (!port || !chrome.runtime?.id) link();
  }

  // A frame can take the focus by itself, and then the keys go there.
  function takeBack() {
    if (!focused()?.matches(FRAMES.join())) return;
    if (chosen) write(); else focused().blur();
  }

  // Gives the keyboard to the note. Some pages take the focus back from inside this very call,
  // since they listened at the window first, and the two would go on for ever. For those the
  // card becomes a modal dialog, and the page can focus nothing. Not for all pages, because
  // to an agent that reads the tab a page behind a modal dialog looks empty.
  let taking = false;
  let contested = false;
  function write() {
    if (taking) { contested = true; return; }
    taking = true;
    note.focus();
    if (contested && !card.matches(':modal')) { card.close(); card.showModal(); note.focus(); }
    taking = false;
  }

  // --- what the user points at ---

  // Every text of the page is taken with this. What stands in fields and editors is left out,
  // also beside the chosen place: it may be private, and nobody pointed at it.
  const FIELD = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[role=combobox]';
  const isField = (e) => e.matches(FIELD) || e.isContentEditable;
  function wordsIn(e) {
    if (isField(e)) return '';
    if (!e.querySelector(FIELD)) return e.innerText || '';
    return [...e.childNodes].map((node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      const display = node.nodeType === Node.ELEMENT_NODE ? getComputedStyle(node).display : 'none';
      if (display === 'none') return '';
      return display.startsWith('inline') && node.tagName !== 'BR' ? wordsIn(node) : ` ${wordsIn(node)} `;
    }).join('');
  }
  const plain = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const CONTROL = 'button,a[href],input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],[contenteditable]:not([contenteditable=false])';
  function at(x, y) {
    let found = null;
    for (let tree = document; tree;) {
      const next = tree.elementsFromPoint(x, y).find((e) => e !== host);
      if (!next || next === found) break;
      found = next; tree = next.shadowRoot;
    }
    return found && (found.closest(CONTROL) || found);
  }
  const ROLES = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'image', SUMMARY: 'button', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading' };
  const roleOf = (e) => e.getAttribute('role') || (e.tagName === 'INPUT' ? { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider' }[e.type] || 'textbox' : ROLES[e.tagName] || '');
  const nameOf = (e) => plain(e.getAttribute('aria-label')
    || (e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(wordsIn).join(' ')
    || [...(e.labels || [])].map(wordsIn).join(' ')
    || e.placeholder || e.alt
    || (e.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(e.type) ? e.value : wordsIn(e))
    || e.title).slice(0, 80);
  const rowOf = (e) => { const row = e.parentElement?.closest('li,tr,[role=row],[role=listitem],article,section,fieldset'); return row ? plain(plain(wordsIn(row)).replace(plain(wordsIn(e)) || nameOf(e), '')).slice(0, 120) : ''; };
  const selectorOf = (e) => {
    const parts = [];
    for (let node = e; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) { parts.unshift(`#${node.id}`); break; }
      const twins = node.parentElement ? [...node.parentElement.children].filter((one) => one.tagName === node.tagName) : [];
      parts.unshift(node.tagName.toLowerCase() + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ''));
    }
    return parts.join(' > ');
  };
  function describe(e) {
    const r = e.getBoundingClientRect(); const row = rowOf(e);
    return {
      target: { role: roleOf(e), name: nameOf(e), ...(row ? { row } : {}) }, tag: e.tagName.toLowerCase(), idAttr: e.id, classes: typeof e.className === 'string' ? e.className : '',
      selector: selectorOf(e), text: plain(wordsIn(e)).slice(0, 300), rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  }

  // --- the box ---

  let outlined = null;
  function outline(element) {
    const shown = Boolean(element && element.isConnected);
    for (const id of ['box', 'tag']) $(id).style.display = shown ? 'block' : 'none';
    if (shown && element !== outlined) $('tag').textContent = [roleOf(element) || element.tagName.toLowerCase(), nameOf(element).slice(0, 50)].filter(Boolean).join(' · ');
    outlined = shown ? element : null;
    if (!shown) return;
    const r = element.getBoundingClientRect();
    Object.assign($('box').style, { left: `${r.left - 2}px`, top: `${r.top - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    Object.assign($('tag').style, { left: `${Math.max(4, r.left)}px`, top: `${r.top > 28 ? r.top - 26 : Math.min(r.bottom + 4, innerHeight - 26)}px` });
  }

  function focused() {
    let e = document.activeElement;
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    return e;
  }
  // Everything about the place is taken now: the page may draw it anew while the user writes.
  function ask(element) {
    settle(); // the dialog the user points into may have opened just now
    chosen = { element, place: describe(element), before: focused() };
    outline(element); cover();
    const r = element.getBoundingClientRect();
    card.style.display = 'block'; words = note.value = '';
    beside(r);
    write();
    photograph(chosen);
  }
  function beside(r) {
    const height = card.offsetHeight; const below = r.bottom + 10;
    Object.assign(card.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - 330))}px`, top: `${below + height < innerHeight ? below : Math.max(8, Math.min(r.top - height - 10, innerHeight - height - 8))}px` });
  }

  // The picture shows the page as the user saw it, with the outline and without our box. The
  // box is only made transparent, so the first letters already go into the note. What stands
  // in fields and frames is painted over, unless the user pointed at that very one.
  // Usually Chrome needs less than 100 ms, but many times that when the computer is busy.
  const PICTURE_MS = 1200; // a user who sees no card for longer clicks again
  const LATE_MS = 2500;    // the comment is being saved, and the card goes away in any case
  const clearly = (seen) => { for (const id of ['bar', 'card', 'tag']) $(id).style.filter = seen ? '' : 'opacity(0)'; $('box').style.background = seen ? '' : 'none'; };
  // Login boxes and password managers like to live in closed trees.
  const anyRoot = (e) => (e !== host && e instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(e) : null);
  const above = (e) => e.assignedSlot || e.parentElement || e.getRootNode().host || null; // as it is drawn
  const lineage = (e) => { const all = []; for (let up = e; up; up = above(up)) all.push(up); return all; };
  // Code editors keep a tiny hidden field, and the text stands beside it. The same in boxes that
  // look like a select: the chosen value stands beside an empty field.
  const CODE = '.monaco-editor,.CodeMirror,.cm-editor,.ace_editor';
  const isChooser = (e) => e.matches('input') && e.matches('[role=combobox],[aria-autocomplete]');
  const chooser = (e) => lineage(e).slice(1, 5).filter((up) => up.getBoundingClientRect().height <= 64).pop() || e;
  // A date or number that is not finished has no value yet, but it is on the screen.
  const holds = (e) => e.matches(FRAMES.join()) || e.matches(CODE) || (e.matches('input')
    ? !/^(button|submit|reset|checkbox|radio|range|color|image|hidden)$/.test(e.type) && (e.value || e.validity.badInput || (isChooser(e) && chooser(e).innerText.trim()))
    : isField(e) && ((e.value || e.innerText || '').trim() || e.querySelector('img,canvas,video')));

  const edges = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const common = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const real = (r) => r.right - r.left >= 1 && r.bottom - r.top >= 1;
  function spread(e) {
    const r = edges(isChooser(e) ? chooser(e) : e);
    if (!e.isContentEditable) return r;
    return { ...r, right: Math.max(r.right, r.left + e.scrollWidth), bottom: Math.max(r.bottom, r.top + e.scrollHeight) }; // its text may run out of it
  }
  const ON_TOP = ':modal,:popover-open,:fullscreen'; // nobody clips these
  // The part of a thing that its scrolling and clipping ancestors let through. In doubt more, for
  // what is left out here stays visible in the picture.
  function shown(e) {
    let r = spread(e); let place = getComputedStyle(e).position;
    // What html says about overflow belongs to the window; if it says nothing, what body says.
    const page = getComputedStyle(document.documentElement);
    const ofTheWindow = [document.documentElement, ...(page.overflowX === 'visible' && page.overflowY === 'visible' ? [document.body] : [])];
    for (let up = e; !up.matches(ON_TOP) && place !== 'fixed';) {
      up = above(up);
      if (!up || ofTheWindow.includes(up)) break;
      const look = getComputedStyle(up);
      if (/^(contents|inline)$/.test(look.display) || (place === 'absolute' && look.position === 'static')) continue;
      const box = edges(up);
      if (look.overflowX !== 'visible') r = { ...r, left: Math.max(r.left, box.left), right: Math.min(r.right, box.right) };
      if (look.overflowY !== 'visible') r = { ...r, top: Math.max(r.top, box.top), bottom: Math.min(r.bottom, box.bottom) };
      place = look.position;
    }
    return r;
  }
  const without = (r, hole) => {
    const h = common(r, hole);
    if (!real(h)) return [r];
    return [{ ...r, bottom: h.top }, { ...r, top: h.bottom }, { ...r, top: h.top, bottom: h.bottom, right: h.left }, { ...r, top: h.top, bottom: h.bottom, left: h.right }].filter(real);
  };

  // What covers fields is not painted over with them: a dialog, a menu, a header, a button over a
  // map. Everything the chosen place stands in may be one, if nothing shines through it.
  const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  function opaque(colour) { // in whatever way it is written
    pixel.clearRect(0, 0, 1, 1); pixel.fillStyle = '#0000'; pixel.fillStyle = colour; pixel.fillRect(0, 0, 1, 1);
    return pixel.getImageData(0, 0, 1, 1).data[3] === 255;
  }
  function covering(element) {
    const all = lineage(element).filter((e) => e !== document.body && e !== document.documentElement);
    const clear = all.findLastIndex((e) => { const look = getComputedStyle(e); return look.opacity !== '1' || look.filter !== 'none' || look.maskImage !== 'none' || look.mixBlendMode !== 'normal' || look.clipPath !== 'none'; });
    return all.slice(clear + 1).filter((e) => opaque(getComputedStyle(e).backgroundColor)).map((e) => {
      const look = getComputedStyle(e); const r = shown(e);
      const round = Math.max(...['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].map((corner) => { const size = parseFloat(look[`border${corner}Radius`]) || 0; return look[`border${corner}Radius`].includes('%') ? (size / 100) * Math.max(r.right - r.left, r.bottom - r.top) : size; }));
      const inset = Math.min(round * 0.3, (r.right - r.left) / 2, (r.bottom - r.top) / 2); // beside a round corner one sees through
      return { e, onTop: all.some((one) => one.matches(ON_TOP)), r: { left: r.left + inset, top: r.top + inset, right: r.right - inset, bottom: r.bottom - inset } };
    });
  }
  function under(x, y) {
    let found = null;
    for (let tree = document; tree;) {
      const next = tree.elementsFromPoint(x, y).find((e) => e !== host);
      if (!next || next === found) break;
      found = next; tree = anyRoot(next);
    }
    return found;
  }
  // Is the cover above the field, there where both are? Things that take no pointer are not found.
  function hides(cover, field, r) {
    const c = common(common(r, cover.r), { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    if (!real(c)) return false;
    const line = lineage(field);
    if (line.includes(cover.e)) return false;
    if (!(cover.onTop && !line.some((e) => e.matches(ON_TOP))) && (getComputedStyle(field).pointerEvents === 'none' || line.some((e) => e.inert))) return false;
    return [[0.5, 0.5], [0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]].every(([x, y]) => {
      const hit = under(c.left + (c.right - c.left) * x, c.top + (c.bottom - c.top) * y);
      return hit && lineage(hit).includes(cover.e);
    });
  }

  // Everything as it lies on the screen now. A page zoomed with two fingers shows a part of itself.
  function scene(element) {
    const fields = treesIn(document, anyRoot).flatMap((tree) => [...tree.querySelectorAll(`${FIELD},${FRAMES.join()},${CODE}`)])
      .filter((e) => e !== element && holds(e) && (isChooser(e) ? chooser(e) : e).checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const covers = fields.length ? covering(element) : [];
    const hidden = fields.flatMap((e) => covers.reduce((parts, cover) => parts.flatMap((r) => (hides(cover, e, r) ? without(r, cover.r) : [r])), [shown(e)].filter(real)));
    const { scale, offsetLeft, offsetTop } = visualViewport;
    const inView = (r) => ({ x: Math.round(r.left - offsetLeft), y: Math.round(r.top - offsetTop), width: Math.round(r.right - r.left), height: Math.round(r.bottom - r.top) });
    return { rect: inView(edges(element)), blank: hidden.map(inView), view: { width: innerWidth / scale, height: innerHeight / scale } };
  }
  let turn = 0;
  const inSight = ({ rect: r, view }) => r.x < view.width && r.y < view.height && r.x + r.width > 0 && r.y + r.height > 0;
  // { picture, frames } of the place as it is now, or null.
  async function shoot(mine, patience) {
    const until = performance.now() + patience; const own = turn += 1; const ours = () => chosen === mine && turn === own && mine.element.isConnected;
    const back = () => { if (turn === own && !sending) clearly(true); }; // a card that is being sent goes away
    let shot = null;
    clearly(false);
    try {
      await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 200); });
      // The page may scroll or fill a field in this moment. Then the paint would miss it, and
      // there is one more try. A picture that is only slow is waited for: a new one is no faster.
      for (let i = 0; i < 2 && !shot && ours(); i += 1) {
        const before = scene(mine.element);
        if (!inSight(before)) break; // scrolled away since
        const taken = await Promise.race([chrome.runtime.sendMessage({ picture: 'take' }), new Promise((done) => { setTimeout(() => done(false), until - performance.now()); })]);
        if (taken === false || !ours()) break;
        if (taken && JSON.stringify(scene(mine.element)) === JSON.stringify(before)) shot = before;
      }
      back();
      if (shot) shot = await chrome.runtime.sendMessage({ picture: shot });
    } catch { shot = null; /* the words count */ }
    back();
    return ours() ? shot : null;
  }
  async function photograph(mine) {
    const shot = await shoot(mine, PICTURE_MS);
    if (!shot) return;
    // Drawn, not loaded: many sites allow no pictures but their own.
    const bytes = Uint8Array.from(atob(shot.picture.slice(shot.picture.indexOf(',') + 1)), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes]));
    if (chosen !== mine || sending) return;
    Object.assign(mine, shot);
    const canvas = $('picture');
    canvas.width = image.width; canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    $('shot').style.display = 'block';
    beside(mine.element.getBoundingClientRect());
  }
  function drop() { chosen.picture = null; chosen.dropped = true; $('shot').style.display = 'none'; write(); }
  function dismiss() {
    const { before } = chosen;
    chosen = null; words = ''; tell(); clearly(true);
    $('shot').style.display = 'none';
    // The page never learned that the focus had gone (see `went` below), so it goes back.
    card.close(); before?.focus({ preventScroll: true }); note.blur();
    card.style.display = 'none'; outline(null); cover();
  }
  async function add() {
    if (sending) return;
    if (!words.trim()) { write(); return; }
    note.readOnly = sending = true;
    // Once, and also when the user closes the page while the picture is being taken.
    const mine = chosen; const text = words.trim(); let sent = null;
    const send = () => (sent ||= chrome.runtime.sendMessage({ comment: { note: text, ...mine.place, title: document.title, picture: mine.picture, frames: mine.frames } }));
    addEventListener('pagehide', send);
    // Chrome was too slow for a picture before. The words wait for it only so long.
    if (!mine.picture && !mine.dropped) Object.assign(mine, await Promise.race([shoot(mine, LATE_MS), new Promise((done) => { setTimeout(done, LATE_MS + 1000); })]));
    let saved = null;
    try { saved = await send(); } catch { /* the extension was reloaded under the page */ }
    removeEventListener('pagehide', send);
    note.readOnly = sending = false; clearly(true);
    if (!saved?.ok) { $('say').textContent = T.failed; return; }
    count += 1;
    $('say').textContent = (saved.elsewhere ? T.elsewhere : T.added)(count);
    if (chosen) dismiss();
  }

  // --- the extension at the other end ---

  let port = null;
  let lost = false;
  let told = false;
  const show = (seen) => { for (const e of [host, card]) e.style.opacity = seen ? 1 : 0; }; // a modal card is drawn apart from the host
  // A port may be closed already before onDisconnect says so. tick() opens the next one.
  const post = (message) => { try { port?.postMessage(message); } catch { port = null; } };
  // An agent may act on this page unless something is written.
  function tell() { const some = Boolean(words.trim()); if (some !== told) post({ writing: told = some }); }
  function link() {
    try { port = chrome.runtime.connect({ name: 'comments' }); }
    catch {
      // The extension was reloaded or removed, and this picker belongs to the old one. It only
      // keeps the words for the user, and no agent can ask it to make way.
      lost = true;
      if (words.trim()) $('say').textContent = T.failed; else end();
      return;
    }
    port.onDisconnect.addListener(() => { port = null; }); // Chrome also ends workers that are idle
    port.onMessage.addListener(({ leave, hide }) => {
      if (leave && !words.trim()) end();
      if (hide === undefined) return;
      show(!hide);
      post({ hidden: hide }); // the picture waits for this, and Chrome draws once more for it
    });
    show(true); told = false;
    post({ box: host.id }); tell();
  }

  // --- events ---

  // All events are taken at the window, before the page. The page sees only the host, and so
  // does a listener here; this finds the part of the box that is meant. A click made with a
  // key has no place, it belongs to the part with the focus.
  const partOf = (event) => ('clientX' in event && !(event.type === 'click' && !event.detail) ? root.elementFromPoint(event.clientX, event.clientY) : root.activeElement);
  const actions = { done: end, cancel: dismiss, add, drop };
  let pressed = null;
  let typing = null;
  let forged = false;
  const inBox = {
    mousemove: () => { if (!chosen) outline(null); },
    mousedown: (event, part) => {
      pressed = part;
      if (!part?.matches('textarea,button')) event.preventDefault(); // the edge of the card takes no focus
    },
    // Selecting text and letting go over a button is no press on that button.
    click: (event, part) => { if (!sending && (part === pressed || !event.detail)) actions[part?.id]?.(); },
    keydown: (event, part) => {
      if (event.key === 'Escape') { escape(event); return; }
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || part !== note) return;
      event.preventDefault();
      if (!event.repeat) add();
    },
    // Only the user adds words. When a script of the page writes into the field with the focus,
    // `input` comes, even marked as trusted, but no `beforeinput` before it. A script can also
    // write from inside an event of the user; then its text is not the announced one. (Dictated
    // lines come one by one after one `beforeinput`, so each is a part of what was announced.)
    beforeinput: (event) => {
      if (forged && event.inputType.startsWith('history')) event.preventDefault(); // undo would bring the foreign words back
      const mine = typing = { type: event.inputType, data: event.data || '' };
      setTimeout(() => { if (typing === mine) typing = null; });
    },
    input: (event) => {
      if (typing && typing.type === event.inputType && (typing.type !== 'insertText' || typing.data.includes(event.data || ''))) words = note.value;
      else { note.value = words; forged = true; }
      tell();
    },
  };

  const swallow = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const hush = (event) => event.stopImmediatePropagation();
  const escape = (event) => { if (event.isComposing) return; swallow(event); if (!chosen) end(); else if (!sending) dismiss(); };
  // While the user writes, every key belongs to the note. While the user chooses, keys still
  // scroll the page, but a second Enter after a comment must not press a button there.
  const key = (event) => {
    if (event.key === 'Escape' && event.type === 'keydown') escape(event);
    else if (chosen) { swallow(event); settle(); write(); }
    else if (event.key === 'Enter' || event.key === ' ') swallow(event);
  };
  // Dialogs with a focus trap pull the focus back as soon as it leaves them, and menus close.
  // So the page does not hear that the focus goes to the box, and cannot take it from there.
  const went = (event) => { if (event.relatedTarget === host) hush(event); };
  const came = (event) => { went(event); if (chosen && event.target !== window) { hush(event); write(); } };
  const onPage = {
    mousemove: (event) => { if (!chosen) outline(at(event.clientX, event.clientY)); },
    click: (event) => { swallow(event); const element = !chosen && at(event.clientX, event.clientY); if (element) ask(element); },
    keydown: key, keypress: key, keyup: key, focus: came, focusin: came, focusout: went,
    blur: (event) => {
      if (event.target !== window) went(event);
      // The focus is going into a frame. Inside this event Chrome would let the frame keep it.
      else if (document.hasFocus()) setTimeout(takeBack);
      // The user went on to DSH: a picker left behind would swallow the next click here.
      else if (!words.trim()) end();
    },
    touchstart: hush, touchend: hush, // a touch that is prevented brings no click
  };
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick', 'contextmenu', 'dblclick']) onPage[type] = swallow;

  function hear(event) {
    const own = event.composedPath()[0] === host;
    if (own) hush(event); // no event of the box goes on into the page
    if (!event.isTrusted) return; // a page can send events of its own
    if (lost && !own) return;
    if (!host.checkVisibility()) settle();
    if (!window[KEY]) return;
    const part = own ? partOf(event) : null;
    if (own && part !== $('plates')) inBox[event.type]?.(event, part); else onPage[event.type]?.(event);
  }
  const TYPES = [...new Set([...Object.keys(inBox), ...Object.keys(onPage), 'compositionstart', 'compositionupdate', 'compositionend', 'copy', 'cut', 'paste', 'dragenter', 'dragover', 'drop', 'wheel'])];
  const options = (type) => ({ capture: true, passive: /^(wheel|touch)/.test(type) }); // the others may be prevented
  const place = () => { outline(outlined); cover(); };

  function end() {
    if (chosen) dismiss();
    if (!window[KEY]) return;
    delete window[KEY];
    for (const type of TYPES) removeEventListener(type, hear, true);
    for (const type of ['scroll', 'resize']) removeEventListener(type, place, true);
    timers.forEach(clearInterval);
    host.remove();
    port?.disconnect();
  }
  for (const type of TYPES) addEventListener(type, hear, options(type));
  for (const type of ['scroll', 'resize']) addEventListener(type, place, { capture: true, passive: true });
  // The whole page is walked seldom: with 60,000 elements that takes several milliseconds.
  const timers = [setInterval(tick, 500), setInterval(() => { trees = treesIn(document); }, 2000)];
  window[KEY] = end;
  tick();
})();
