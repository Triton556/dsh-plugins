// Makes the icons of the extension out of two drawings: node dsh-browser-bridge/icons/make.mjs
//
// small.svg is drawn for the toolbar of Chrome, where the icon is 16 points wide: a larger pointer
// and a wider gap. large.svg is for the list of extensions. The pictures are committed, so an
// install needs no step for them. 20 and 24 are for screens at 125 and 150 percent: Chrome would
// scale a larger picture down, and the edges would blur.

import fs from 'node:fs';
import { startChrome } from '../test/support/chrome.mjs';

const SMALL = [16, 20, 24, 32];
const LARGE = [48, 128];
const here = (name) => new URL(name, import.meta.url);

const chrome = await startChrome();
try {
  const { targetId } = await chrome.cdp('Target.createTarget', { url: 'about:blank' });
  const page = await chrome.session(targetId);
  await chrome.cdp('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, page);
  for (const [drawing, sizes] of [['small.svg', SMALL], ['large.svg', LARGE]]) for (const size of sizes) {
    await chrome.cdp('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false }, page);
    await chrome.evaluate(page, `(async () => {
      document.body.style.margin = 0;
      document.body.innerHTML = '<img width=${size} height=${size} style="display:block" src="data:image/svg+xml;base64,${fs.readFileSync(here(drawing)).toString('base64')}">';
      await document.images[0].decode();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    })()`);
    const { data } = await chrome.cdp('Page.captureScreenshot', { format: 'png' }, page);
    fs.writeFileSync(here(`../extension/icons/${size}.png`), Buffer.from(data, 'base64'));
  }
} finally { await chrome.close(); }
console.log(`Made ${[...SMALL, ...LARGE].join(', ')}.`);
