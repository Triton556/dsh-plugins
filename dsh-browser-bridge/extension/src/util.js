export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

// Decoration (badge, tab group) must never fail the command it decorates.
export async function quietly(fn) {
  try { return await fn(); } catch { return undefined; }
}

// Text that the page chose, for use inside a message: one line, short, in quotes.
export const said = (value, max = 80) => (Array.isArray(value) ? value.map((one) => said(one, max)).join(' and ') : JSON.stringify(clip(value, max)));
