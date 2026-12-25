// What a refusal means for a program, and what to do then.
//
// Every code of the bridge has its line here (a test looks after that). An answer has three
// parts: what is wrong, whether anything reached the page, and the next step, where
// possible as code that can be copied.

const q = (value) => JSON.stringify(value);
// A description as the agent would write it.
export const written = (target) => `{${[target.role && `role: ${q(target.role)}`, target.name && `name: ${q(target.name)}`, target.row !== undefined && target.row !== '' && `row: ${q(target.row)}`].filter(Boolean).join(', ')}}`;
const FORMS = { type: (target) => `"text", {into: ${target}}`, upload: (target) => `"file", {into: ${target}}`, scroll: (target) => `{in: ${target}}`, picture: (target) => `{of: ${target}}`, drag: (target) => `${target}, …` };
const call = (step, target) => { const method = step.method || step.op; return `tab.${method}(${(FORMS[method] || ((one) => one))(written(target))})`; };
const rowFor = (step, near) => (step.target && step.target.row !== undefined && !step.target.row.source ? step.target.row : near.row);

const NOTHING = 'Nothing was pressed or filled in by this step.';
const LOOK = 'Look at the page: inspect(await tab.look()).';

export const HINTS = {
  // --- the element ---
  NOT_FOUND: (error, step) => {
    const { near = [], fields } = error.data || {};
    // Ready to copy only when the row is the one that was meant and just the button in it
    // has another name. A row that says something else now is a new decision.
    const other = near.find((one) => one.fits && one.named) || near.find((one) => one.fits && (!step.target?.role || one.role === step.target.role));
    if (!other && near.length) return `${NOTHING} This is not what you asked for any more, so decide again.`;
    if (fields) return `${NOTHING} Use the label exactly as it stands in the list.`;
    return `${NOTHING}${other ? ` If you mean that one: ${call(step, { role: other.role, name: other.name, row: rowFor(step, other) })}` : ''}`;
  },
  SEVERAL: (error, step) => {
    const [first] = error.data?.several || [];
    if (error.data?.field) return `${NOTHING} Name the field with its row: tab.fill([{name: ${q(step.name || first?.name || 'Name')}, row: "…", value: "…"}]).`;
    return `${NOTHING} Say which one by words that stand beside it${first?.row ? `, for example row: ${q(first.row.split(/\s+/).slice(0, 2).join(' '))}` : ''}; several words of one row: row: ["name", "state"].`;
  },
  ROW_CHANGED: (error, step) => {
    const now = error.data?.change?.other?.[0]; const id = step.target && [step.target.row].flat()[0];
    return `${NOTHING} You decided by the old state, so decide again. If the step is still right, name what the row says now: ${call(step, { ...step.target, row: [id, now].filter(Boolean) })}`;
  },
  STALE_REF: () => `${NOTHING} The page has changed since you got this element. Describe it instead: {role, name, row}.`,
  INVALID_REF: () => `${NOTHING} Pass {role, name, row}, or an element from tab.all().`,
  TARGET_DISABLED: () => `${NOTHING} The page wants something else first: a required field, a checkbox, or the end of loading.`,
  TARGET_HIDDEN: () => `${NOTHING} It may sit in a closed menu or in another tab of the page. Open that first.`,
  TARGET_COVERED: () => `${NOTHING} Close what lies over it first: a banner, a question or an open menu.`,
  // --- the input ---
  // The extension knows which options and formats there are.
  VALUE_NOT_APPLIED: (error) => (error.next && !forTools.test(error.next) ? `${error.next.replace(/\.$/, '')}.` : 'The page did not take the value. Try tab.type(text, {into}) or click the control by hand.'),
  UNSUPPORTED_INPUT: () => NOTHING,
  NOTHING_COPIED: () => 'Copy first: a Copy button of the page, or tab.key("MOD+C"); that step returns {copied}. What the user copied is not for you.',
  NOT_FOCUSED: () => `${NOTHING} Name the field: tab.type(text, {into: {name: "…"}}).`,
  INVALID_ARGUMENT: () => NOTHING,
  INVALID_SELECTOR: () => `${NOTHING} Wait for a visible text instead.`,
  REPEATED: () => `${NOTHING} It may have been sent already and only take its time: wait for the result with {expect: "…"} on the button (it waits 10 s), or look. If it has to be sent a second time: tab.click(target, {again: true}).`,
  UNCERTAIN: () => `The step may have happened. Do not repeat it before you know. ${LOOK}`,
  READ_FIRST: () => `${NOTHING} ${LOOK}`,
  // --- questions of the page ---
  DIALOG_OPEN: () => 'The page waits for an answer: tab.dialog(true) for OK, tab.dialog(false) for Cancel.',
  NO_DIALOG: () => 'No question is open. Go on with the page.',
  // --- results ---
  EXPECT_NOT_MET: () => 'The step itself was sent and stays done. See what the page says instead before you go on.',
  EXPECT_BEFORE: () => 'The step itself was sent and stays done. Expect something that only this step brings, such as its number or name.',
  EXPECT_UNKNOWN: () => `The step itself was sent. ${LOOK}`,
  NOT_YET: () => LOOK,
  // --- tabs ---
  TAB_REQUIRED: () => 'Take the tab from browser.open(url), browser.tabs() or browser.tab(id).',
  TAB_CLOSED: () => 'Open it again: const tab = await browser.open(url).',
  TAB_UNLOADED: () => 'Load it: await tab.reload().',
  TAB_CRASHED: () => 'Load it again: await tab.reload().',
  TAB_UNAVAILABLE: () => 'Open the page in a tab of your own: browser.open(url).',
  TAB_OWNED: () => 'Another agent works in this tab. Open the page in a tab of your own: browser.open(url).',
  NOT_CLAIMED: () => 'This tab belongs to the user. When the task is about it: await tab.claim(). Otherwise open your own: browser.open(url).',
  NOT_YOUR_TAB: () => 'The user opened this tab, so it stays open. Give it back: await tab.release().',
  STOPPED_BY_USER: () => 'The user stopped your work in Chrome. Ask in the chat whether to go on. After a yes: browser.open(url, {resume: true}).',
  // --- pages ---
  NAVIGATION_FAILED: () => 'Check the address, or try again in a moment.',
  PAGE_NOT_SUPPORTED: () => 'Only http and https pages can be used. tab.look(), tab.text() and tab.picture() show what a page has; its source is not available.',
  PAGE_NOT_RESPONDING: () => 'The page is busy. Wait a little: await pause(2000).',
  PAGE_SCRIPT_FAILED: () => LOOK,
  RELOAD_WOULD_RESEND: () => 'Reloading would send the form again. Open the address anew: tab.goto(url).',
  SITE_BLOCKED: () => 'The user closed this site to agents. Do without it and say so.',
  SITE_READ_ONLY: () => 'The user allows only reading on this site. Tell the user what is to be done there.',
  // --- files and pictures ---
  FILE_NOT_FOUND: () => 'The path starts at the working folder.',
  FILE_OUTSIDE_WORKSPACE: () => 'Only files in the working folder can go to a page. Copy it there if the user agrees.',
  FILE_ACCESS_OFF: () => 'The user has to switch on "Allow access to file URLs" for DSH Browser Bridge in chrome://extensions.',
  CAPTURE_UNAVAILABLE: () => 'Read the page with tab.look() or tab.text().',
  FILE_EXISTS: () => 'Nothing was written over. Choose another name.',
  DOWNLOAD_NOT_STARTED: (error) => (error.data?.clicked ? `The click itself is done. If the server needs longer, tab.download() without a target waits for its file. ${LOOK}` : 'Name the link or button: tab.download({name: "…"}).'),
  DOWNLOAD_RUNNING: () => 'It goes on by itself. To wait further: tab.download(undefined, {to: "…"}).',
  FILE_UNREACHABLE: (error) => `${error.data?.clicked ? 'Do not download it again.' : NOTHING} Only the user can allow it. On a Mac: answer the question macOS may be showing now, or System Settings, Privacy & Security, Files and Folders, DeepSeek Harness, Downloads Folder. ${error.data?.clicked ? 'Tell the user where the file is. Once it is allowed, tab.download(undefined, {to: "…"}) takes it, during the next two minutes.' : 'Without {to: …} the file stays in the download folder and the step works.'}`,
  HISTORY_OFF: () => 'Only the user can open it: right click on the icon of DSH Browser Bridge in Chrome, Options, "Agents may search the browsing history". Tell the user, or go on without it.',
  VIDEO_FAILED: () => 'What was done in the tab stays done. Go on without a video, or try once more.',
  DOWNLOAD_FAILED: () => 'Say so to the user, or try the link once more.',
  USER_COMMENTING: () => `${NOTHING} Work in another tab, or wait: await pause(10000), then try again. Do not reload the page: the comment would be lost.`,
  // --- the connection ---
  BROWSER_NOT_RUNNING: () => 'It did not come back within ten seconds. Ask the user to open Chrome, or to switch the extension on in chrome://extensions.',
  BROWSER_CHANGED: () => 'inspect(await browser.status()) tells what has changed. Ask the user which Chrome profile to use.',
  BRIDGE_DENIED: () => 'Show the user the output of: node dsh-browser-bridge/setup.mjs check',
  PROTOCOL_MISMATCH: () => 'The user has to press Reload on DSH Browser Bridge in chrome://extensions and restart DSH.',
  SESSION_LOST: () => LOOK,
  CHROME_ERROR: () => LOOK,
  DEADLINE_EXCEEDED: () => LOOK,
  CANCELLED: () => 'The call was stopped.',
  CALLER_UNKNOWN: () => 'Call the tool from a normal agent session.',
  REQUEST_TOO_LARGE: () => 'Send it in smaller parts.',
  RESULT_TOO_LARGE: () => 'Ask for less: tab.look({row: "…"}) or tab.all({role: "link"}).',
  UNKNOWN_COMMAND: () => 'The user has to press Reload on DSH Browser Bridge in chrome://extensions.',
  UNKNOWN: () => LOOK,
  INTERNAL: () => LOOK,
};

// Advice for the single tools names tools that a program does not have.
const forTools = /browser_[a-z]+/;

export function explain(error, step = {}) {
  const code = error.code || 'INTERNAL';
  const { target } = step;
  const name = target && [target.role, typeof target.name === 'string' && q(target.name)].filter(Boolean).join(' ');
  const message = String(error.message || error).replace(/[.\s]+$/, '').replace(/^this element\b/, name || 'this element')
    // References are for the single tools; a program has never seen one.
    .replace(/\bs\d+e\d+ \(([^)]*)\)/g, '$1').replace(/\bs\d+e\d+\b/g, name || 'the element');
  const own = (HINTS[code] || HINTS.INTERNAL)(error, step);
  const extra = error.next && !forTools.test(error.next) && !HINTS[code] ? ` ${error.next}` : '';
  return { code, message: `${message}. ${own}${extra}`.trim() };
}

// Mistakes of the program itself. `line` is the text of the line where it stopped.
const ELSEWHERE = {
  fetch: 'There is no fetch here. Open the address in a tab: browser.open(url), or many at once: browser.read([url, …]).',
  document: 'The program does not run in the page. Use tab.look(), tab.text(), tab.all({role, name, row}).',
  window: 'The program does not run in the page. Use tab.look(), tab.text(), tab.all({role, name, row}).',
  page: 'A page is a tab here: const tab = await browser.open(url).',
  tab: 'No variable "tab" is left from an earlier program. Take the tab again: const [tab] = await browser.tabs(), or open one: browser.open(url).',
  require: 'There are no modules, files or network here, only browser, inspect and plain JavaScript.',
  process: 'There are no modules, files or network here, only browser, inspect and plain JavaScript.',
  Buffer: 'There are no modules, files or network here, only browser, inspect and plain JavaScript.',
  URL: 'There is no URL class here. Put the address together as a text.',
};
// `text`: the line of the program where it happened, if it is known.
export function programHint(name, message, text = '') {
  const missing = /^'?([\w$]+)'? is not defined/.exec(message);
  if (missing) return ELSEWHERE[missing[1]] || `Nothing is called "${missing[1]}". Variables of earlier programs stay, unless that program stopped before it set them.`;
  if (name === 'TypeError' && /of (undefined|null)/.test(message)) return 'Something is empty there: a search without a result, or a missing await. inspect(...) the value before it.';
  const value = /\.(url|title|id|name|role|value|row|href)\(\)/.exec(text);
  if (name === 'TypeError' && value && /not a function/.test(message)) return `${value[1]} is a value, not a function: write .${value[1]} without brackets.`;
  if (name === 'TypeError' && /not a function|not iterable/.test(message)) return 'A missing await is the usual reason: tab.look(), tab.text(), tab.all() and browser.tabs() all need one.';
  if (/out of memory/.test(message)) return 'The program collected too much. Keep only what you need from each page.';
  return '';
}
