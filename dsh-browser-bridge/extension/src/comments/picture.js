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

// `blank`: places that are painted over. Returns a data: address, or null when the tab is no
// longer the one in front: then the picture would show another page.
export async function pictureOf(tabId, { rect, blank, view }) {
  const tab = await visible(tabId);
  if (!tab) return null;
  const taken = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  if ((await visible(tabId))?.url !== tab.url) return null;
  const whole = await createImageBitmap(await (await fetch(taken)).blob());
  const cut = around(rect, view);
  const dense = whole.width / view.width; // pixels of the screen for one of the page
  const scale = Math.min(dense, LONGEST / Math.max(cut.width, cut.height));
  const canvas = new OffscreenCanvas(Math.round(cut.width * scale), Math.round(cut.height * scale));
  const draw = canvas.getContext('2d');
  draw.drawImage(whole, cut.x * dense, cut.y * dense, cut.width * dense, cut.height * dense, 0, 0, canvas.width, canvas.height);
  whole.close();
  for (const one of blank) {
    draw.fillStyle = '#c9ced9';
    draw.fillRect((one.x - cut.x) * scale, (one.y - cut.y) * scale, one.width * scale, one.height * scale);
    if (one.width < 60 || one.height < 14) continue;
    draw.fillStyle = '#5b6270'; draw.font = `${11 * scale}px sans-serif`; draw.textBaseline = 'middle';
    draw.fillText('hidden', (one.x - cut.x + 6) * scale, (one.y - cut.y + one.height / 2) * scale);
  }
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:image/jpeg;base64,${btoa(text)}`;
}
