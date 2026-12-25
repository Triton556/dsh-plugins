// State of the bridge for the line under the composer: connected or not, and
// which agent holds which tab. Several windows ask at once, so answers are shared
// for a short time.

export function createStatusReader(broker, { ttlMs = 2000, now = Date.now } = {}) {
  let answer = null;
  let at = 0;
  let running = null;
  return function read() {
    if (answer && now() - at < ttlMs) return Promise.resolve(answer);
    if (!running) {
      running = broker.request({ op: 'overview' }, { acting: false, deadlineMs: 3000 })
        .then(({ tabs, comments = 0 }) => ({ state: 'connected', comments, tabs: tabs.map(({ tabId, agent, title, url }) => ({ tabId, agent, title, url })) }))
        .catch((error) => ({ state: { BROWSER_NOT_RUNNING: 'missing', PROTOCOL_MISMATCH: 'outdated' }[error.code] || 'error', tabs: [], error: String(error.message || error).slice(0, 200) }))
        .then((value) => { answer = value; at = now(); running = null; return value; });
    }
    return running;
  };
}
