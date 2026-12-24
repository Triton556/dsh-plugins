// One element of a page as one line. The same function runs in two places: for what the
// tool shows by itself, and inside the sandbox for tab.look() (run.mjs puts its text into
// api.js). So it uses nothing from outside of itself.
export function line(e, withRow) {
  const quoted = (value) => JSON.stringify(value);
  const control = /^(button|link|checkbox|radio|switch|combobox|listbox|textbox|searchbox|spinbutton|slider|menuitem\w*|clickable|date|time|datetime)$/;
  const parts = [e.role];
  if (e.name) parts.push(quoted(e.name));
  if (e.value !== undefined) parts.push(`= ${quoted(e.value)}`);
  for (const state of ['checked', 'pressed', 'selected', 'expanded']) if (e[state] !== undefined) parts.push(e[state] === true ? state : e[state] === false ? `not ${state}` : `${state}=${e[state]}`);
  for (const state of ['disabled', 'required', 'readonly', 'invalid']) if (e[state]) parts.push(state);
  if (e.options) parts.push(`[${e.options.join(' | ')}]`);
  if (e.href) parts.push(`→ ${e.href}`);
  // Of an element that is the only one of its kind the row says nothing that its neighbours
  // in the list do not say; written at every element it was a third of all that agents read.
  if (e.row && control.test(e.role) && (e.twin || !e.name || withRow)) parts.push(` (in ${quoted(e.row.length > 90 ? `${e.row.slice(0, 90)}…` : e.row)})`);
  return parts.join(' ');
}
