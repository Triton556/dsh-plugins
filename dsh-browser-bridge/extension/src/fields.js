// Form fields: sets a value the way the page expects it and reads it back.

import { BridgeError } from './errors.js';
import { send } from './debugger.js';
import { callInFrame, callOnObject, findInFrame, listFrames } from './frames.js';
import * as inPage from './in-page.js';
import { said, sleep } from './util.js';
import { clickTarget, insertText, pressOne, readyForInput } from './input.js';

const SWITCH_MS = 1500; // a switch may wait for its server before it moves

const TRUE = /^(true|on|yes|1|checked)$/i;
const FALSE = /^(false|off|no|0|unchecked)$/i;

const normal = (value) => String(value).replace(/\r\n?/g, '\n');

// Returns the value the field shows afterwards.
export async function fillField(tab, target, field, sending, lookAgain) {
  const on = (fn, ...args) => callOnObject(tab, target.frame, target.objectId, fn, ...args);
  await on(inPage.checkTarget);
  const about = await on(inPage.describeField);
  const value = field.value === undefined || field.value === null ? '' : String(field.value);
  await readyForInput(tab, target.frame);

  if (about.kind === 'toggle') {
    const want = TRUE.test(value) ? true : FALSE.test(value) ? false : null;
    if (want === null) throw new BridgeError('VALUE_NOT_APPLIED', `${target.ref} is a ${target.role}: it takes "true" or "false", not ${JSON.stringify(value)}`, { next: 'Pass "true" to switch it on.' });
    if (about.checked === want) return { value: want, unchanged: true };
    if (about.radio && !want) throw new BridgeError('VALUE_NOT_APPLIED', 'a radio button is switched off by choosing another one', { next: 'Set the other radio button to "true".' });
    if (about.aria) await clickTarget(tab, target, {}, sending, lookAgain);
    else { sending(); await on(inPage.clickElement); }
    let now = await on(inPage.toggleState);
    for (const until = Date.now() + SWITCH_MS; now !== want && Date.now() < until;) { await sleep(100); now = await on(inPage.toggleState); }
    // It was clicked. Calling that a refusal would make the agent click again.
    return now === want ? { value: now } : { value: now, note: `was clicked and still shows ${now ? 'on' : 'off'}; it may change later or the page may ask something` };
  }

  if (about.kind === 'select') {
    const values = Array.isArray(field.values) && field.values.length ? field.values.map(String) : [value];
    sending();
    await on(inPage.chooseOptions, values);
    const shown = await on(inPage.fieldValue);
    const exact = values.length === 1 && shown.trim().toLowerCase() !== values[0].trim().toLowerCase() && !(await on(inPage.hasOptionValue, values[0]));
    return { value: shown, ...(exact ? { note: `there is no option ${said(values[0])}; the only one that starts like it was chosen` } : {}) };
  }

  if (about.kind === 'typed-value') {
    sending();
    await on(inPage.setTypedValue, value);
    return { value: await on(inPage.fieldValue) };
  }

  const before = await on(inPage.fieldValue);
  await on(inPage.focusForTyping);
  await on(inPage.hasFocus);
  await on(inPage.selectAllText);
  sending();
  // Real text input: frameworks and rich editors see the same events as from a
  // keyboard. Assigning the value directly would go unnoticed by many of them.
  if (value) await insertText(tab, normal(value), target.frame.sessionId);
  else await pressOne(tab, 'DELETE', target.frame.sessionId);
  let now;
  try {
    now = normal(await on(inPage.fieldValue));
    if (now === normal(value) || await on(inPage.holdsValue, normal(value))) return { value: now };
    await sleep(500); // the page may still be working with it
    now = normal(await on(inPage.fieldValue));
  } catch (error) {
    if (!['CHROME_ERROR', 'SESSION_LOST', 'STALE_REF'].includes(error.code)) throw error;
    return { value: '', note: 'the page moved on after it got the value' };
  }
  if (now === normal(value)) return { value: now };
  if (now === normal(before) || (!now && value)) {
    throw new BridgeError('VALUE_NOT_APPLIED', `the page did not keep ${said(value)}; ${target.ref} shows ${said(now)}`, {
      next: 'The field did receive it, and a code field may have sent it on already. Read the page before you enter anything again.', data: { applied: false },
    });
  }
  return { value: now, note: 'the page changed the text' };
}

// The field is often hidden behind a button, and the button is what the agent sees.
// Pressing it makes the page ask for a file, which names the right field.
const ASKS_MS = 5000;
export async function fileFieldFor(tab, target, sending, pressed, lookAgain) {
  if (await callOnObject(tab, target.frame, target.objectId, inPage.isFileField)) return target;
  tab.fileChooser = null;
  await clickTarget(tab, target, {}, () => { sending(); pressed(target); }, lookAgain);
  for (const until = Date.now() + ASKS_MS; !tab.fileChooser && Date.now() < until;) await sleep(50);
  if (tab.fileChooser) return { ...tab.fileChooser };
  throw new BridgeError('UNCERTAIN', `${target.ref} ${target.role} ${said(target.name)} was pressed, but the page did not ask for a file`, {
    next: 'Read the tab: something else may have opened. No file was uploaded.', data: { settled: true },
  });
}

const fileAccessOff = () => new BridgeError('FILE_ACCESS_OFF', 'Chrome does not let the extension read local files; nothing was uploaded', {
  next: 'Ask the user to switch on "Allow access to file URLs" for DSH Browser Bridge in chrome://extensions.', data: { settled: true },
});

export async function uploadFiles(tab, target, files, sending, given) {
  const about = target.objectId
    ? await callOnObject(tab, target.frame, target.objectId, inPage.checkFileField)
    : { multiple: target.multiple };
  if (files.length > 1 && !about.multiple) throw new BridgeError('VALUE_NOT_APPLIED', 'this field takes one file', { next: 'Upload the files one at a time.' });
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) throw fileAccessOff();
  sending();
  // The page has them from here on, also when it answers with a dialog.
  given(files.map((file) => file.split(/[\\/]/).pop()));
  try { await send(tab, 'DOM.setFileInputFiles', { files, backendNodeId: target.backendNodeId }, target.frame); }
  catch (error) {
    if (error.code === 'CHROME_ERROR' && /not allowed/i.test(error.message)) throw fileAccessOff();
    throw error;
  }
  const objectId = target.objectId || (await send(tab, 'DOM.resolveNode', { backendNodeId: target.backendNodeId }, target.frame)).object.objectId;
  const names = await callOnObject(tab, target.frame, objectId, inPage.fileNames);
  // Many upload widgets take the file and empty the field, so that the same file can be
  // chosen again.
  if (!names.length) return { files: files.map((file) => file.split(/[\\/]/).pop()), note: 'the page took it out of the field, as many upload forms do; look for it in the list on the page' };
  if (names.length !== files.length) throw new BridgeError('VALUE_NOT_APPLIED', `the field holds ${names.length} files instead of ${files.length}`, { next: 'Read the page: it may have taken the files already or refused them.', data: { applied: false } });
  return { files: names };
}

// Most pages have one file field, often hidden behind a button. Then there is
// nothing to ask the agent.
export async function theOnlyFileField(tab) {
  const { frames } = await listFrames(tab);
  const found = [];
  for (const frame of frames) for (const field of await callInFrame(tab, frame, inPage.fileFields)) found.push({ frame, ...field });
  if (found.length === 1) return { frame: found[0].frame, ...(await findInFrame(tab, found[0].frame, inPage.onlyFileField)) };
  throw new BridgeError('INVALID_REF', found.length ? `the page has ${found.length} file fields: ${found.map((field) => said(field.name || 'without a name', 40)).join(', ')}` : 'the page has no file field yet', {
    next: 'Click the upload button of the one you need, then call browser_upload again without ref.',
  });
}
