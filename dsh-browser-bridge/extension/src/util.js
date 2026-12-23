export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

// Decoration (badge, tab group) must never fail the command it decorates.
export async function quietly(fn) {
  try { return await fn(); } catch { return undefined; }
}
