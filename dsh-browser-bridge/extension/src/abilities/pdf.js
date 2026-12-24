// A page as a PDF, the way it would be printed, with text that can be selected.

import { emulateFocus, send } from '../debugger.js';
import { assertNothingClosed } from '../page.js';

export const commands = ({ readTab }) => ({
  pdf: (request) => readTab(request, async (tab, info) => {
    await emulateFocus(tab);
    await assertNothingClosed(tab, true);
    const { data } = await send(tab, 'Page.printToPDF', { printBackground: true, landscape: request.args.landscape === true, preferCSSPageSize: true }, { timeoutMs: 40000 });
    await assertNothingClosed(tab, true); // a frame may have come meanwhile
    return { data, title: info.title };
  }),
});
