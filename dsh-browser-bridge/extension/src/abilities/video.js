// A video of what happens in a tab, with a mark where the agent clicks. Chrome sends a
// picture only when the page changes, so a still page costs nothing. The pictures become a
// file in a hidden page of the extension (video-maker.js), and the plugin fetches it in parts.

import { emulateFocus, send } from '../debugger.js';
import { BridgeError } from '../errors.js';
import { listAllFrames } from '../frames.js';
import { assertNothingClosed } from '../page.js';
import { frameProblem } from '../policy.js';
import { quietly, sleep } from '../util.js';

const LONGEST_MS = 5 * 60000;
const SHORTEST_MS = 80; // about twelve pictures a second
const MOST = 60 * 1024 * 1024; // characters of pictures that are kept
const BATCH = 4 * 1024 * 1024;
const LINGERS_MS = 1000; // the last picture of a page may arrive after the news of the next one
const LAST_LOOK_MS = 3000; // for the pictures that came last
const FORGOTTEN_MS = 5 * 60000;
const PAGE = 'src/abilities/video-maker.html';
const PICTURES = { format: 'jpeg', quality: 75, maxWidth: 1280, maxHeight: 1280 };

const films = new Map(); // id -> { owner, tabId, answer, timer }: films that somebody may still fetch

export function session(tab) {
  tab.hearers.add((method, params) => {
    const film = tab.recording;
    if (!film) return;
    // A page may only pass through a closed site, and be elsewhere before anybody could look.
    if (method === 'Page.frameNavigated' && frameProblem(params.frame.url, tab.policy)) film.closedAt = Date.now();
    if (method !== 'Page.screencastFrame') return;
    send(tab, 'Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    if (film.size + params.data.length > MOST || Date.now() - film.began > LONGEST_MS) { film.full = true; return; }
    const at = Date.now();
    film.work = film.work.then(() => keep(tab, film, at, params));
  });
}

async function beginPictures(tab) {
  await send(tab, 'Page.stopScreencast').catch(() => {});
  await send(tab, 'Page.startScreencast', PICTURES);
}

async function keep(tab, film, at, { data, metadata }) {
  const allowed = await mayBeShown(tab, film);
  const lingers = at - film.closedAt < LINGERS_MS;
  if (lingers) film.leftOut = true;
  if (lingers || !allowed) {
    // A page that then stands still sends no other picture, only a new beginning does.
    clearTimeout(film.again);
    film.again = setTimeout(() => { if (tab.recording === film) quietly(() => beginPictures(tab)); }, LINGERS_MS);
    return;
  }
  film.view = { width: metadata.deviceWidth, height: metadata.deviceHeight };
  // Of several pictures in one short moment the last one stays. Leaving out pictures by
  // count loses the last one before a pause, and with it the result of a click.
  const before = film.pictures.at(-1);
  if (before && at - before.at < SHORTEST_MS) { film.size += data.length - before.data.length; before.data = data; return; }
  film.size += data.length;
  film.pictures.push({ at, data });
}

// Asked when a frame has come or changed. While the page holds a frame of a closed site it
// is asked for every picture, since a hidden frame can be shown at any moment.
async function mayBeShown(tab, film) {
  if (film.frameNews === tab.frameNews && !film.holdsClosed) return true;
  const { frameNews } = tab;
  try {
    film.holdsClosed = (await listAllFrames(tab)).closed.length > 0;
    if (film.holdsClosed) await assertNothingClosed(tab, true);
    film.frameNews = frameNews;
    return true;
  } catch (error) {
    if (error.code === 'SITE_BLOCKED') film.closedAt = Date.now();
    return false;
  }
}

// Whatever was done in the tab stays done, so a video that fails is a known outcome.
const failed = (message) => new BridgeError('VIDEO_FAILED', message, { data: { settled: true } });
const maker = (film) => chrome.runtime.sendMessage({ film }).then((answer) => { if (!answer || answer.error) throw failed(`the video could not be made${answer && answer.error ? `: ${answer.error}` : ''}`); return answer; });

// One after the other: a hidden page that is just closing must not be taken for an open one.
let door = Promise.resolve();
const atDoor = (run) => { const next = door.then(run); door = next.catch(() => {}); return next; };
const openMaker = () => atDoor(async () => { if (!await chrome.offscreen.hasDocument()) await chrome.offscreen.createDocument({ url: PAGE, reasons: ['BLOBS'], justification: 'Makes a video file of a recorded tab' }); });
const closeMaker = () => atDoor(async () => { if (!films.size) await chrome.offscreen.closeDocument(); });

// A film ends when it was fetched, when making it fails, when its agent ends, or some
// minutes after anybody asked for it; the hidden page goes with the last one.
function keepFilm(id) {
  const film = films.get(id);
  clearTimeout(film.timer);
  film.timer = setTimeout(() => letFilmGo(id), FORGOTTEN_MS);
}
async function letFilmGo(id) {
  clearTimeout(films.get(id)?.timer);
  films.delete(id);
  await quietly(() => maker({ op: 'drop', id }));
  await quietly(closeMaker);
}
export const agentEnded = (agentId) => Promise.all([...films].filter(([, film]) => film.owner === agentId).map(([id]) => letFilmGo(id)));

async function start(tab, sending) {
  if (tab.recording) throw new BridgeError('INVALID_ARGUMENT', 'this tab is being recorded already');
  await assertNothingClosed(tab, true);
  sending();
  await emulateFocus(tab);
  tab.recording = {
    began: Date.now(), size: 0, pictures: [], marks: [], work: Promise.resolve(), closedAt: 0,
    mark(x, y) { if (this.view) this.marks.push({ at: Date.now(), x: x / this.view.width, y: y / this.view.height }); },
  };
  try { await beginPictures(tab); }
  catch (error) { tab.recording = null; throw failed(`Chrome did not start the recording (${error.message})`); }
  tab.keep.add('video');
  return { recording: true };
}

async function stop(tab, owner, sending) {
  const film = tab.recording;
  // A program that was stopped while it waited for its film asks once more.
  const [, made] = [...films].findLast(([, one]) => one.owner === owner.id && one.tabId === tab.tabId && one.answer) || [];
  if (!film && made) return made.answer;
  if (!film) throw new BridgeError('INVALID_ARGUMENT', 'nothing is being recorded in this tab', { next: 'The recording ends when the tab is closed or released.' });
  sending();
  const end = film.full ? film.pictures.at(-1)?.at : Date.now();
  tab.recording = null; tab.keep.delete('video');
  await quietly(() => send(tab, 'Page.stopScreencast'));
  await Promise.race([film.work, sleep(LAST_LOOK_MS)]);
  const { pictures } = film;
  if (!pictures.length) throw failed(film.leftOut ? 'a site the user closed to agents was in the tab all the time' : 'Chrome sent no picture of this tab');
  const id = crypto.randomUUID();
  films.set(id, { owner: owner.id, tabId: tab.tabId });
  try {
    await openMaker();
    for (let list = pictures; list.length;) { let n = 1; for (let size = list[0].data.length; n < list.length && size + list[n].data.length < BATCH; n += 1) size += list[n].data.length; await maker({ op: 'add', id, pictures: list.slice(0, n) }); list = list.slice(n); }
    const { duration, size, width, height } = await maker({ op: 'make', id, marks: film.marks, end });
    if (!films.has(id)) throw failed('the agent has ended');
    films.get(id).answer = { film: id, seconds: Math.round(duration / 100) / 10, size, width, height, ...(film.full ? { cut: true } : {}), ...(film.leftOut ? { leftOut: true } : {}) };
    keepFilm(id);
    return films.get(id).answer;
  } catch (error) { await letFilmGo(id); throw error instanceof BridgeError ? error : failed(`the video could not be made (${error.message})`); }
}

export const commands = ({ actOnTab }) => ({
  record: (request) => actOnTab(request, (tab, sending) => (request.args.on === false ? stop(tab, request.owner, sending) : start(tab, sending))),

  // One part after the other; with the last one the film is let go.
  async 'record.part'({ args, owner }) {
    if (films.get(args.film)?.owner !== owner.id) throw new BridgeError('INVALID_ARGUMENT', 'there is no such film');
    keepFilm(args.film);
    const part = await maker({ op: 'part', id: args.film, from: Number(args.from) || 0 });
    if (!part.next) await letFilmGo(args.film);
    return part;
  },
});
