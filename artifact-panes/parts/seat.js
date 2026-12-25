// The place in the panel where a page sits. A changed page is loaded behind the one that is
// shown, gets the place and the words of the user, and only then takes the seat: nothing jumps
// and nothing flashes. What the page says comes from keeper.js, which runs inside it.

const ASK_MS = 1500;      // a page that hangs does not answer, one on a busy computer answers late
const RESTORE_MS = 1500;
const LOAD_MS = 6000;
const VISIBLE_MS = 300;   // until a panel that is shown again has its size
const SETTLE_MS = 1000;   // the frame and the page in it tell of a load by different ways
const LEFT_AGAIN_MS = 10000;
const HOLD_MS = 1000;
const HOLD_TIMES = 20;    // so long a new version waits for the user to stop typing, or for a busy page
const ROUNDS = 6;         // what the user does while the new page gets ready is taken over as well
const SANDBOX = 'allow-scripts allow-modals allow-forms'; // form-action 'none' in the policy keeps forms from leaving
const OF_THE_USER = ['dsh-page-press', 'dsh-page-open'];  // count only from the page that is shown

const same = (a, b) => JSON.stringify({ ...a, typing: 0 }) === JSON.stringify({ ...b, typing: 0 });
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// look(frame): names the frame. policy: what the page may load; it stands in the page as well,
// here it also keeps foreign sites out. told(data, frame): a word of keeper.js, which no script of
// the page can make up. hear(data, frame): a message of the page itself. shown(frame): this frame
// is the page now, null when none is. left(again): a script of the page sent it to another
// address; the artifact is back, or not when it happens again at once. mixed(): the new version
// brought another text into a field that the user had changed; theirs stands there.
export function createSeat(box, { policy = '', look = () => {}, told = () => {}, hear = () => {}, shown = () => {}, left = () => {}, mixed = () => {} }) {
  const pages = new Set();
  let live = null;      // the page on the screen
  let turn = 0;         // only the last show() may take the seat
  let leftAt = 0;
  let latest = null;
  let blind = false;    // the page was loaded while the panel was hidden, so its charts are empty

  function open(url, hidden) {
    const frame = box.ownerDocument.createElement('iframe');
    const page = { frame, answers: new Map(), port: null, asked: 0, loads: 0, toldLoads: 0 };
    frame.setAttribute('sandbox', SANDBOX);
    if (policy) frame.setAttribute('csp', policy);
    frame.setAttribute('allow', 'clipboard-write'); // for its "Copy"; Chrome still asks for a press
    frame.className = 'dap-frame';
    look(frame);
    if (hidden) frame.style.visibility = 'hidden';
    page.here = new Promise((done) => { page.greet = done; });
    page.ask = (type, more, ms) => new Promise((done) => {
      const id = `ask-${(page.asked += 1)}`;
      page.answers.set(id, done);
      setTimeout(() => { page.answers.delete(id); done(null); }, ms);
      page.here.then(() => page.port.postMessage({ type, id, ...more }));
    });
    page.loaded = new Promise((done) => {
      frame.addEventListener('load', () => {
        page.loads += 1;
        done();
        // The artifact tells of each of its loads. A document that does not is a foreign one.
        setTimeout(() => { if (page.loads > page.toldLoads) wentAway(page); }, SETTLE_MS);
      });
    });
    page.close = () => { pages.delete(page); page.port?.close(); frame.remove(); };
    pages.add(page);
    frame.src = url;
    box.append(frame);
    return page;
  }

  function wentAway(page, { state = null, pressed = false } = {}) {
    if (!pages.has(page)) return;
    // A button of the page that leads elsewhere may be pressed twice.
    const again = !pressed && Date.now() - leftAt < LEFT_AGAIN_MS;
    leftAt = Date.now();
    page.close();
    if (live === page) { live = null; shown(null); }
    if (!again && latest) show(latest[0], 'all', state);
    left(again);
  }

  function greeted(page, port) {
    page.port = port;
    port.onmessage = ({ data }) => {
      if (data.type === 'dsh-page-done') { page.answers.get(data.id)?.(data.state || {}); page.answers.delete(data.id); }
      else if (data.type === 'dsh-page-loaded') page.toldLoads += 1;
      else if (data.type === 'dsh-page-bye') wentAway(page, data);
      else if (page === live || !OF_THE_USER.includes(data.type)) told(data, page.frame);
    };
    page.greet();
  }
  const onMessage = (event) => {
    const { data, ports, source } = event;
    if (!data || typeof data.type !== 'string') return;
    for (const page of pages) {
      if (page.frame.contentWindow !== source) continue;
      // keeper.js runs before everything else in the page, so the first greeting is its own.
      if (data.type === 'dsh-page-here') { if (!page.port && ports[0]) greeted(page, ports[0]); } else hear(data, page.frame);
      return;
    }
  };
  const view = box.ownerDocument.defaultView;
  view.addEventListener('message', onMessage);

  // keep: 'all' takes over the place and what the user filled in, 'place' only the place,
  // 'nothing' is a page of its own.
  // left: the state of a page that is gone already.
  async function show(url, keep, leftState = null) {
    latest = [url, keep];
    const own = turn += 1;
    for (const page of [...pages]) if (page !== live) page.close();
    const old = live;
    const stale = () => own !== turn;
    let holds = keep === 'all' ? HOLD_TIMES : 0;
    // The state of the old page, once the user has stopped typing. A page that is busy answers
    // later; one that hangs never does, and then nothing can be saved.
    const ask = async () => {
      let state = await old.ask('dsh-page-save', {}, ASK_MS);
      while (!stale() && holds > 0 && (!state || state.typing)) { holds -= state ? 1 : 2; if (state) await wait(HOLD_MS); state = await old.ask('dsh-page-save', {}, ASK_MS); }
      return state && keep === 'place' ? { x: state.x, y: state.y, heading: state.heading, hash: state.hash } : state;
    };
    let state = old && keep !== 'nothing' ? await ask() : leftState;
    if (stale()) return;
    blind = !box.clientWidth;
    const page = open(url + (state?.hash || ''), Boolean(state));
    if (!state) { old?.close(); live = page; }
    let isLoaded = false;
    page.loaded.then(() => { isLoaded = true; });
    await Promise.race([page.loaded, wait(LOAD_MS)]);
    const gone = () => stale() || !pages.has(page);
    let conflicts = 0;
    if (state && !gone()) {
      conflicts = (await page.ask('dsh-page-restore', { state }, RESTORE_MS))?.conflicts || 0;
      for (let i = 0; i < ROUNDS && old && !gone(); i += 1) {
        const now = await ask();
        if (!now || same(now, state)) break;
        state = now;
        await page.ask('dsh-page-restore', { state, quick: true }, RESTORE_MS);
      }
    }
    if (gone()) return;
    if (live !== page) {
      const focused = box.ownerDocument.activeElement === old?.frame;
      page.frame.style.visibility = '';
      old?.close();
      live = page;
      if (focused) { page.frame.focus({ preventScroll: true }); page.port.postMessage({ type: 'dsh-page-focus', focus: state.focus }); }
    }
    shown(page.frame);
    if (conflicts) mixed();
    // Whoever talks to the page needs the finished one.
    if (!isLoaded) page.loaded.then(() => { if (live === page) shown(page.frame); });
  }

  // DSH hides the panel of another chat or tab without a size. A chart that was drawn there has
  // none either, so the page is loaded once more when it can be seen.
  const sizes = new view.ResizeObserver(() => {
    if (!blind || !box.clientWidth) return;
    blind = false;
    setTimeout(() => { if (latest && live) show(latest[0], 'all'); }, VISIBLE_MS);
  });
  sizes.observe(box);

  function empty() {
    turn += 1; latest = null;
    for (const page of [...pages]) page.close();
    if (live) { live = null; shown(null); }
  }
  return {
    show, empty,
    lookAgain: () => { for (const page of pages) look(page.frame); },
    close: () => { sizes.disconnect(); empty(); view.removeEventListener('message', onMessage); },
  };
}
