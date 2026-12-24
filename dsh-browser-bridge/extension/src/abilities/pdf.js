// A page as a PDF, the way it would be printed, with text that can be selected.

import { emulateFocus, send } from '../debugger.js';

export const commands = ({ readTab }) => ({
  pdf: (request) => readTab(request, async (tab, info) => {
    await emulateFocus(tab);
    const { data } = await send(tab, 'Page.printToPDF', { printBackground: true, landscape: request.args.landscape === true, preferCSSPageSize: true }, { timeoutMs: 40000 });
    return { data, title: info.title };
  }),
});
