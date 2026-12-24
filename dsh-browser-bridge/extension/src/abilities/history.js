// Pages the user visited, for "the article I read last week". Chrome keeps this apart: the
// extension may read it only after the user switched it on in the options of the extension,
// and Chrome asks once more there. An agent can neither switch it on nor see that dialog.

import { BridgeError } from '../errors.js';
import { assertAllowed } from '../policy.js';
import { clip } from '../util.js';
import { withoutSecrets } from './log.js';

const DAY_MS = 86400000;
const MOST = 200;

const open = (url, policy) => { try { assertAllowed(url, policy); return true; } catch { return false; } };

export const commands = () => ({
  async history({ args, policy }) {
    if (!chrome.history) throw new BridgeError('HISTORY_OFF', 'the user has not opened the browsing history to agents');
    const days = Math.min(Math.max(Number(args.days) || 30, 1), 3650);
    const found = await chrome.history.search({ text: String(args.match || ''), startTime: Date.now() - days * DAY_MS, maxResults: 1000 });
    const pages = found.filter((one) => /^https?:/i.test(one.url) && open(one.url, policy)).sort((a, b) => b.lastVisitTime - a.lastVisitTime);
    return { pages: pages.slice(0, MOST).map((one) => ({ title: clip(one.title || '', 160), url: withoutSecrets(one.url), visited: new Date(one.lastVisitTime).toISOString().slice(0, 16), times: one.visitCount })), total: pages.length };
  },
});
