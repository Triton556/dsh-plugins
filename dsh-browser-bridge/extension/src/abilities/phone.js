// A tab that takes itself for a phone: narrow, with touch, and the server is told so as
// well. Only this one tab changes. Chrome ends it together with the debugger session, so
// the session is kept as long as the tab is a phone.

import { send } from '../debugger.js';
import { navigate } from '../page.js';

const PHONE = { width: 390, height: 844 };
const chromeVersion = () => (/Chrome\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || '125.0.0.0';

export const commands = ({ actOnTab }) => ({
  phone: (request) => actOnTab(request, async (tab, sending) => {
    const { on, width, height } = request.args;
    sending();
    if (on === false) {
      await send(tab, 'Emulation.clearDeviceMetricsOverride');
      await send(tab, 'Emulation.setTouchEmulationEnabled', { enabled: false });
      await send(tab, 'Emulation.setUserAgentOverride', { userAgent: '' });
      tab.keep.delete('phone');
    } else {
      const version = chromeVersion();
      const size = { width: Math.min(Math.max(Number(width) || PHONE.width, 200), 2000), height: Math.min(Math.max(Number(height) || PHONE.height, 200), 3000) };
      await send(tab, 'Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 2, mobile: true });
      await send(tab, 'Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await send(tab, 'Emulation.setUserAgentOverride', {
        userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split('.')[0]}.0.0.0 Mobile Safari/537.36`,
        userAgentMetadata: { brands: [{ brand: 'Chromium', version: version.split('.')[0] }, { brand: 'Google Chrome', version: version.split('.')[0] }], fullVersion: version, platform: 'Android', platformVersion: '14.0.0', architecture: '', model: 'K', mobile: true },
      });
      tab.keep.add('phone');
    }
    // The server and the page learn of it only when the page is loaded anew.
    return { ...(await navigate(tab, { action: 'reload' }, request.job, () => {})), opened: true };
  }),
});
