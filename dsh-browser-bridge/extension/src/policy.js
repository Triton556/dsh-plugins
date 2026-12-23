// Which sites the user closed to agents or allows only for reading. The rules come
// with every request and hold for whole pages, for frames inside other pages, and
// for the place a redirect ends at.

import { BridgeError } from './errors.js';
import { clip } from './util.js';

// The address bar form of a host: сбербанк.рф and a trailing dot are other
// spellings of the same site.
function siteOf(text) {
  const name = String(text).trim().replace(/^[a-z]+:\/\//i, '').replace(/^\*\./, '').replace(/[/?#].*$/, '');
  try { return new URL(`http://${name}`).host.replace(/\.(?=:|$)/, ''); } catch { return ''; }
}

const hostMatches = (host, rule) => {
  const name = siteOf(rule);
  return Boolean(name) && (host === name || host.endsWith(`.${name}`));
};

export function assertAllowed(url, policy = {}, acting = false) {
  if (!/^https?:/i.test(url || '')) {
    throw new BridgeError('PAGE_NOT_SUPPORTED', `the bridge works with http and https pages, not ${clip(url || 'an empty tab', 80)}`, { next: 'Open the page you need with browser_open.' });
  }
  const { hostname, host } = new URL(url);
  const names = [siteOf(hostname), siteOf(host)];
  const listed = (rules) => (rules || []).some((rule) => names.some((name) => hostMatches(name, rule)));
  if (listed(policy.blockedSites)) throw new BridgeError('SITE_BLOCKED', `the user closed ${hostname} to agents`, { next: 'Leave this site alone and tell the user if the task needs it.' });
  if (acting && listed(policy.readOnlySites)) throw new BridgeError('SITE_READ_ONLY', `the user allows only reading on ${hostname}`, { next: 'Tell the user what has to be done there.' });
}

// Frames without an address of their own (about:blank, srcdoc) belong to the page
// around them.
export function frameProblem(url, policy, acting = false) {
  if (!/^https?:/i.test(url || '')) return null;
  try { assertAllowed(url, policy, acting); return null; } catch (error) { return error; }
}

// A tab as agents may see it: of a closed site not even the title.
export function shown(tab, policy) {
  const url = tab.pendingUrl || tab.url || '';
  const problem = frameProblem(url, policy);
  if (problem) return { tabId: tab.id, title: '(a site the user closed to agents)', url: '' };
  return { tabId: tab.id, title: clip(tab.title, 120), url: clip(url, 300) };
}
