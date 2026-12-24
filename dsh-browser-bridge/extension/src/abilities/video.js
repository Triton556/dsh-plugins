// A video of what happens in a tab, with a mark where the agent clicks. Chrome sends a
// picture only when the page changes, so a still page costs nothing. The pictures become a
// file in a hidden page of the extension (video-maker.js), and the plugin fetches it in parts.

import { emulateFocus, send } from '../debugger.js';
import { BridgeError } from '../errors.js';
import { quietly } from '../util.js';

const LONGEST_MS = 5 * 60000;
const SHORTEST_MS = 80; // about twelve pictures a second
const MOST = 60 * 1024 * 1024; // characters of pictures that are kept
const BATCH = 4 * 1024 * 1024;
const PAGE = 'src/abilities/video-maker.html';

const ready = new Map(); // id of a finished film -> the owner that may fetch it

export function session(tab) {
  tab.hearers.add((method, params) => {
    const film = tab.recording;
    if (method !== 'Page.screencastFrame' || !film) return;
    send(tab, 'Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    const { metadata } = params;
    if (film.size + params.data.length > MOST || Date.now() - film.began > LONGEST_MS) { film.full = true; return; }
    film.view = { width: metadata.deviceWidth, height: metadata.deviceHeight };
    // Of several pictures in one short moment the last one stays. Leaving out pictures by
    // count loses the last one before a pause, and with it the result of a click.
    const now = Date.now(); const before = film.pictures.at(-1);
    if (before && now - before.at < SHORTEST_MS) { film.size += params.data.length - before.data.length; before.data = params.data; return; }
    film.size += params.data.length;
    film.pictures.push({ at: now, data: params.data });
  });
}

const maker = (film) => chrome.runtime.sendMessage({ film }).then((answer) => { if (!answer || answer.error) throw new BridgeError('VIDEO_FAILED', `the video could not be made${answer && answer.error ? `: ${answer.error}` : ''}`); return answer; });

async function start(tab, sending) {
  if (tab.recording) throw new BridgeError('INVALID_ARGUMENT', 'this tab is being recorded already');
  sending();
  await emulateFocus(tab);
  tab.recording = {
    began: Date.now(), size: 0, pictures: [], marks: [],
    mark(x, y) { if (this.view) this.marks.push({ at: Date.now(), x: x / this.view.width, y: y / this.view.height }); },
  };
  tab.keep.add('video');
  await send(tab, 'Page.stopScreencast').catch(() => {});
  await send(tab, 'Page.startScreencast', { format: 'jpeg', quality: 75, maxWidth: 1280, maxHeight: 1280 });
  return { recording: true };
}

async function stop(tab, owner, sending) {
  const film = tab.recording;
  if (!film) throw new BridgeError('INVALID_ARGUMENT', 'nothing is being recorded in this tab', { next: 'The recording ends when the tab is closed or released.' });
  sending();
  const end = film.full ? film.pictures.at(-1)?.at : Date.now();
  tab.recording = null; tab.keep.delete('video');
  await quietly(() => send(tab, 'Page.stopScreencast'));
  if (!film.pictures.length) throw new BridgeError('VIDEO_FAILED', 'Chrome sent no picture of this tab');
  const id = crypto.randomUUID();
  if (!await chrome.offscreen.hasDocument()) await chrome.offscreen.createDocument({ url: PAGE, reasons: ['BLOBS'], justification: 'Makes a video file of a recorded tab' });
  for (let list = film.pictures; list.length;) { let n = 1; for (let size = list[0].data.length; n < list.length && size + list[n].data.length < BATCH; n += 1) size += list[n].data.length; await maker({ op: 'add', id, pictures: list.slice(0, n) }); list = list.slice(n); }
  const made = await maker({ op: 'make', id, marks: film.marks, end });
  ready.set(id, owner.id);
  return { film: id, seconds: Math.round(made.duration / 100) / 10, size: made.size, width: made.width, height: made.height, ...(film.full ? { cut: true } : {}) };
}

export const commands = ({ actOnTab }) => ({
  record: (request) => actOnTab(request, (tab, sending) => (request.args.on === false ? stop(tab, request.owner, sending) : start(tab, sending))),

  // One part after the other; with the last one the film is let go.
  async 'record.part'({ args, owner }) {
    if (ready.get(args.film) !== owner.id) throw new BridgeError('INVALID_ARGUMENT', 'there is no such film');
    const part = await maker({ op: 'part', id: args.film, from: Number(args.from) || 0 });
    if (!part.next) { ready.delete(args.film); const { left } = await maker({ op: 'drop', id: args.film }); if (!left) await quietly(() => chrome.offscreen.closeDocument()); }
    return part;
  },
});
