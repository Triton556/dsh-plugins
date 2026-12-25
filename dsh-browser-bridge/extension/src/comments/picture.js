// A picture of the place the user comments on: what they see there, cut to the place and a
// little around it, without what stands in fields.
//
// Taken as a picture of the visible tab, so no debugger and no bar of Chrome.

const AROUND = 64;                             // the neighbourhood says where the place is
const AT_LEAST = { width: 520, height: 280 };  // a small button alone tells nothing
const LONGEST = 1400;                          // enough to read the text on a dense screen
const QUALITY = 0.86;

// The place with its neighbourhood, inside the window. All in the pixels of the page.
export function around(rect, view) {
  const side = (start, size, least, whole) => {
    const wanted = Math.min(Math.max(size + 2 * AROUND, least), whole);
    const from = Math.min(Math.max(start + size / 2 - wanted / 2, 0), whole - wanted);
    return [from, wanted];
  };
  // Of a place larger than the window only the visible part counts.
  const seen = (start, size, whole) => { const from = Math.max(start, 0); return [from, Math.max(0, Math.min(start + size, whole) - from)]; };
  const [x, width] = side(...seen(rect.x, rect.width, view.width), AT_LEAST.width, view.width);
  const [y, height] = side(...seen(rect.y, rect.height, view.height), AT_LEAST.height, view.height);
  return { x, y, width, height };
}

const visible = async (tabId) => { const tab = await chrome.tabs.get(tabId); return tab.active ? tab : null; };

// Two steps, because the box of the picker is invisible during the first one.
const taken = new Map(); // tabId -> { picture, frames }: the window as a data: address, and what stood in it
const KEPT_MS = 5000;     // nothing is painted over in it yet, so it does not stay

const framesIn = async (tabId) => ((await chrome.webNavigation.getAllFrames({ tabId })) || []).map((frame) => frame.url);

// False when the tab is no longer the one in front: then the picture would show another page.
export async function take(tabId) {
  const own = {};
  taken.set(tabId, own); // one that was asked for earlier and comes later does not count
  const tab = await visible(tabId);
  if (!tab) return false;
  const before = await framesIn(tabId);
  const picture = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 95 });
  if ((await visible(tabId))?.url !== tab.url) return false;
  const frames = [...new Set([...before, ...await framesIn(tabId)])];
  if (taken.get(tabId) !== own) return false;
  Object.assign(own, { picture, frames });
  setTimeout(() => { if (taken.get(tabId) === own) taken.delete(tabId); }, KEPT_MS);
  return true;
}

// `blank`: places that are painted over. Returns { picture: a data: address, frames }.
export async function cut(tabId, { rect, blank, view }) {
  const one = taken.get(tabId);
  taken.delete(tabId);
  if (!one?.picture) return null;
  const whole = await createImageBitmap(await (await fetch(one.picture)).blob());
  const part = around(rect, view);
  const dense = whole.width / view.width; // pixels of the screen for one of the page
  const scale = Math.min(dense, LONGEST / Math.max(part.width, part.height));
  const canvas = new OffscreenCanvas(Math.round(part.width * scale), Math.round(part.height * scale));
  const draw = canvas.getContext('2d');
  draw.drawImage(whole, part.x * dense, part.y * dense, part.width * dense, part.height * dense, 0, 0, canvas.width, canvas.height);
  whole.close();
  for (const one of blank) {
    draw.fillStyle = '#c9ced9';
    draw.fillRect((one.x - part.x) * scale, (one.y - part.y) * scale, one.width * scale, one.height * scale);
    if (one.width < 60 || one.height < 14) continue;
    draw.fillStyle = '#5b6270'; draw.font = `${11 * scale}px sans-serif`; draw.textBaseline = 'middle';
    draw.fillText('hidden', (one.x - part.x + 6) * scale, (one.y - part.y + one.height / 2) * scale);
  }
  // The outline of the picker may lie under the paint.
  draw.strokeStyle = '#4d6bfe'; draw.lineWidth = 2 * scale;
  draw.strokeRect((rect.x - part.x - 1) * scale, (rect.y - part.y - 1) * scale, (rect.width + 2) * scale, (rect.height + 2) * scale);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { picture: `data:image/jpeg;base64,${btoa(text)}`, frames: one.frames };
}
