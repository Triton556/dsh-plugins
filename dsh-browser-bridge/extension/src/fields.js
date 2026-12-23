// Form fields: sets a value the way the page expects it and reads it back.

import { BridgeError } from './errors.js';
import { emulateFocus, send } from './debugger.js';
import { callOnObject } from './frames.js';
import * as inPage from './in-page.js';
import { clickTarget, insertText, pressOne } from './input.js';

const TRUE = /^(true|on|yes|1|checked)$/i;
const FALSE = /^(false|off|no|0|unchecked)$/i;

const normal = (value) => String(value).replace(/\r\n?/g, '\n');

// Returns the value the field shows afterwards.
export async function fillField(tab, target, field, sending) {
  const on = (fn, ...args) => callOnObject(tab, target.frame, target.objectId, fn, ...args);
  await on(inPage.checkTarget);
  const about = await on(inPage.describeField);
  const value = field.value === undefined || field.value === null ? '' : String(field.value);
  await emulateFocus(tab);

  if (about.kind === 'toggle') {
    const want = TRUE.test(value) ? true : FALSE.test(value) ? false : null;
    if (want === null) throw new BridgeError('VALUE_NOT_APPLIED', `${target.ref} is a ${target.role}: it takes "true" or "false", not ${JSON.stringify(value)}`, { next: 'Pass "true" to switch it on.' });
    if (about.checked === want) return { value: want, unchanged: true };
    if (about.radio && !want) throw new BridgeError('VALUE_NOT_APPLIED', 'a radio button is switched off by choosing another one', { next: 'Set the other radio button to "true".' });
    sending();
    // The visible part of a styled checkbox is often a label over a hidden input.
    if (about.aria) await clickTarget(tab, target, {}, () => {}); else await on(inPage.clickElement);
    const now = await on(inPage.toggleState);
    if (now !== want) throw new BridgeError('VALUE_NOT_APPLIED', `the page kept ${target.ref} ${now ? 'on' : 'off'}`, { next: 'The page may ask something first. Read the tab again.', data: { applied: false } });
    return { value: now };
  }

  if (about.kind === 'select') {
    const values = Array.isArray(field.values) && field.values.length ? field.values.map(String) : [value];
    sending();
    await on(inPage.chooseOptions, values);
    return { value: await on(inPage.fieldValue) };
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
  const now = normal(await on(inPage.fieldValue));
  if (now === normal(value)) return { value: now };
  if (now === normal(before) || (!now && value)) {
    throw new BridgeError('VALUE_NOT_APPLIED', `the page did not accept ${JSON.stringify(value.slice(0, 80))}; ${target.ref} shows ${JSON.stringify(now.slice(0, 80))}`, {
      next: 'Check the format the field expects, or type it with browser_type.', data: { applied: false },
    });
  }
  return { value: now, reformatted: true };
}

export async function uploadFiles(tab, target, files, sending) {
  const about = target.objectId
    ? await callOnObject(tab, target.frame, target.objectId, inPage.checkFileField)
    : { multiple: target.multiple };
  if (files.length > 1 && !about.multiple) throw new BridgeError('VALUE_NOT_APPLIED', 'this field takes one file', { next: 'Upload the files one at a time.' });
  sending();
  try { await send(tab, 'DOM.setFileInputFiles', { files, backendNodeId: target.backendNodeId }, target.frame); }
  catch (error) {
    if (error.code === 'CHROME_ERROR' && /not allowed/i.test(error.message)) {
      throw new BridgeError('FILE_ACCESS_OFF', 'Chrome does not let the extension read local files', { next: 'Ask the user to switch on "Allow access to file URLs" for DSH Browser Bridge in chrome://extensions.' });
    }
    throw error;
  }
  return target.objectId ? callOnObject(tab, target.frame, target.objectId, inPage.fileNames).catch(() => null) : null;
}
