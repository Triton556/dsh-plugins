// The place in the panel where a page sits. A changed page is loaded behind the one that is
// shown, gets the place and the words of the user, and only then takes the seat: nothing jumps
// and nothing flashes. What the page says comes from keeper.js, which runs inside it.

const ASK_MS = 1500;      // a page that hangs does not answer, one on a busy computer answers late
const RESTORE_MS = 1500;
const LOAD_MS = 6000;
const SETTLE_MS = 1000;   // the greeting of a page and its load event come by different ways
const LEFT_AGAIN_MS = 10000;
const HOLD_MS = 1000;
const HOLD_TIMES = 20;    // so long a new version waits for the user to stop typing
const SANDBOX = 'allow-scripts allow-modals allow-forms'; // form-action 'none' in the policy keeps forms from leaving

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// look(frame): names the frame. hear(data, frame): a message of the page. shown(frame): this
// frame is the page now, null when none is. left(again): a script of the page sent it to
// another address; the artifact is back, or not when it happens again at once.
export function createSeat(box, { look = () => {}, hear = () => {}, shown = () => {}, left = () => {} }) {
  const pages = new Set();
  let live = null;      // the page on the screen
  let turn = 0;         // only the last show() may take the seat
  let leftAt = 0;
  let latest = null;

  function open(url, hidden) {
    const frame = box.ownerDocument.createElement('iframe');
    const page = { frame, answers: new Map(), greetings: 0, loads: 0, asked: 0 };
    frame.setAttribute('sandbox', SANDBOX);
    frame.className = 'dap-frame';
    look(frame);
    if (hidden) frame.style.visibility = 'hidden';
    page.loaded = new Promise((done) => {
      frame.addEventListener('load', () => {
        page.loads += 1; done();
        // Every artifact greets. A document that does not is a foreign one.
        setTimeout(() => { if (pages.has(page) && page.loads > page.greetings) wentAway(page); }, SETTLE_MS);
      });
    });
    page.ask = (type, more, ms) => new Promise((done) => {
      const id = `ask-${(page.asked += 1)}`;
      page.answers.set(id, done);
      setTimeout(() => { page.answers.delete(id); done(null); }, ms);
      frame.contentWindow?.postMessage({ type, id, ...more }, '*');
    });
    page.close = () => { pages.delete(page); frame.remove(); };
    pages.add(page);
    frame.src = url;
    box.append(frame);
    return page;
  }

  function wentAway(page) {
    const again = Date.now() - leftAt < LEFT_AGAIN_MS;
    leftAt = Date.now();
    page.close();
    if (live === page) { live = null; shown(null); }
    if (!again && latest) show(...latest);
    left(again);
  }

  const onMessage = (event) => {
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    for (const page of pages) {
      if (page.frame.contentWindow !== event.source) continue;
      if (data.type === 'dsh-page-here') page.greetings += 1;
      else if (data.type === 'dsh-page-done') { page.answers.get(data.id)?.(data.state || {}); page.answers.delete(data.id); }
      else hear(data, page.frame);
      return;
    }
  };
  const view = box.ownerDocument.defaultView;
  view.addEventListener('message', onMessage);

  // keep: 'all' takes over the place and what the user filled in, 'place' only the place,
  // 'nothing' is a page of its own.
  async function show(url, keep) {
    latest = [url, keep];
    const own = turn += 1;
    for (const page of [...pages]) if (page !== live) page.close();
    const old = live;
    let state = null;
    if (old && keep !== 'nothing') {
      state = await old.ask('dsh-page-save', {}, ASK_MS);
      for (let i = 0; keep === 'all' && state?.typing && i < HOLD_TIMES && own === turn; i += 1) { await wait(HOLD_MS); state = await old.ask('dsh-page-save', {}, ASK_MS); }
      if (own !== turn) return;
      if (state && keep === 'place') state = { x: state.x, y: state.y, heading: state.heading };
    }
    const page = open(url, Boolean(state));
    if (!state) { old?.close(); live = page; }
    await Promise.race([page.loaded, wait(LOAD_MS)]);
    if (state && pages.has(page)) await page.ask('dsh-page-restore', { state }, RESTORE_MS);
    if (own !== turn || !pages.has(page)) return;
    if (live !== page) {
      const focused = box.ownerDocument.activeElement === old?.frame;
      page.frame.style.visibility = '';
      old?.close();
      live = page;
      if (focused) { page.frame.focus({ preventScroll: true }); page.frame.contentWindow.postMessage({ type: 'dsh-page-focus', focus: state.focus }, '*'); }
    }
    shown(page.frame);
  }

  function empty() {
    turn += 1; latest = null;
    for (const page of [...pages]) page.close();
    if (live) { live = null; shown(null); }
  }
  return {
    show, empty,
    lookAgain: () => { for (const page of pages) look(page.frame); },
    close: () => { empty(); view.removeEventListener('message', onMessage); },
  };
}
