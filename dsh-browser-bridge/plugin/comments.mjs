// Comments of the user on their way from the extension to a message box. Every window of DSH
// asks as soon as it comes to the front, so several ask at the same moment, and one comment
// must not become the task of two agents.

const LENT_MS = 15000;

export function createCommentDesk(broker, { policy, lentMs = LENT_MS, now = Date.now } = {}) {
  const lent = new Map();     // id -> until when it belongs to the window that asked first
  const arrived = new Set();  // in a message box; the extension may still have it
  const ask = (done) => broker.request({ op: 'comments', policy, args: { done } }, { acting: false, deadlineMs: 5000 });
  return {
    // A window that closes before it has shown a comment never says so, hence the time limit.
    async take() {
      const { comments } = await ask([]);
      const late = comments.filter(({ id }) => arrived.has(id)).map(({ id }) => id);
      if (late.length) await ask(late);
      const free = comments.filter(({ id }) => !arrived.has(id) && !(lent.get(id) > now()));
      for (const { id } of free) lent.set(id, now() + lentMs);
      return free;
    },
    async done(ids) {
      for (const id of ids) { arrived.add(id); lent.delete(id); }
      await ask(ids);
    },
  };
}
