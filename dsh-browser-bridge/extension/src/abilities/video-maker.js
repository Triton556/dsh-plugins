// Turns the pictures of a recording into a video. A hidden page of the extension, because a
// service worker has no video encoder. It gets pictures and gives back parts of a file.

import { webm } from './webm.js';

const films = new Map(); // id -> { pictures, marks, file }
const MARK_MS = 700; // how long a click stays visible
const KEY_MS = 3000;
const PART = 3 * 1024 * 1024;

const bytesOf = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const base64Of = (bytes) => { let all = ''; for (let i = 0; i < bytes.length; i += 32768) all += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(all); };

async function make({ pictures, marks }, { end }) {
  const first = await createImageBitmap(new Blob([bytesOf(pictures[0].data)]));
  const width = first.width - (first.width % 2); const height = first.height - (first.height % 2);
  const canvas = new OffscreenCanvas(width, height); const pen = canvas.getContext('2d');
  const chunks = []; let broken = null;
  const encoder = new VideoEncoder({ output: (chunk) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); chunks.push({ time: Math.round(chunk.timestamp / 1000), key: chunk.type === 'key', data }); }, error: (error) => { broken = error; } });
  encoder.configure({ codec: 'vp8', width, height, bitrate: 1500000, framerate: 12 });
  // Every moment at which the picture differs: a new picture, a click, the end of its mark.
  const moments = [...new Set([...pictures.map((one) => one.at), ...marks.flatMap((one) => [one.at, one.at + MARK_MS]), end])].filter((at) => at >= pictures[0].at && at <= end).sort((a, b) => a - b);
  let next = 0; let shown = first; let lastKey = -Infinity;
  for (const at of moments) {
    let picture = null;
    while (next < pictures.length && pictures[next].at <= at) { picture = pictures[next]; next += 1; }
    if (picture) shown = await createImageBitmap(new Blob([bytesOf(picture.data)]));
    const scale = Math.min(width / shown.width, height / shown.height);
    pen.fillStyle = '#fff'; pen.fillRect(0, 0, width, height); pen.drawImage(shown, 0, 0, shown.width * scale, shown.height * scale);
    for (const mark of marks) if (at >= mark.at && at < mark.at + MARK_MS) { pen.beginPath(); pen.arc(mark.x * width, mark.y * height, 14, 0, Math.PI * 2); pen.fillStyle = '#4d6bfe55'; pen.strokeStyle = '#4d6bfe'; pen.lineWidth = 3; pen.fill(); pen.stroke(); }
    const time = at - pictures[0].at; const key = time - lastKey >= KEY_MS; if (key) lastKey = time;
    const frame = new VideoFrame(canvas, { timestamp: time * 1000 });
    encoder.encode(frame, { keyFrame: key }); frame.close();
    while (encoder.encodeQueueSize > 6 && !broken) await new Promise((done) => { encoder.addEventListener('dequeue', done, { once: true }); });
    if (broken) throw broken;
  }
  await encoder.flush(); encoder.close();
  const duration = end - pictures[0].at;
  return { file: webm({ width, height, duration, chunks }), duration, width, height };
}

chrome.runtime.onMessage.addListener(({ film }, sender, answer) => {
  if (!film || sender.id !== chrome.runtime.id || sender.tab) return undefined;
  const one = films.get(film.id) || { pictures: [], marks: [] };
  if (film.op === 'add') { films.set(film.id, one); one.pictures.push(...film.pictures); answer({}); return undefined; }
  if (film.op === 'part') { answer({ data: base64Of(one.file.subarray(film.from, film.from + PART)), next: film.from + PART < one.file.length ? film.from + PART : 0 }); return undefined; }
  if (film.op === 'drop') { films.delete(film.id); answer({ left: films.size }); return undefined; }
  one.marks = film.marks;
  make(one, film).then(({ file, ...about }) => { one.file = file; one.pictures = []; answer({ ...about, size: file.length }); }, (error) => answer({ error: String(error && error.message || error) }));
  return true;
});
