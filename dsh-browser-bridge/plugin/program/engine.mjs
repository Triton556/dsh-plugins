// Runs programs, one sandbox for each agent. Variables stay until the sandbox is dropped:
// after a quarter of an hour without a program, or when a program had to be cut off.

import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

const IDLE_MS = 15 * 60000;
const START_MS = 20000;
// How long a stopped program may still take to end by itself.
const GRACE_MS = 1500;

let compiled;
const module = () => (compiled ||= readFile(new URL('./vendor/quickjs/quickjs.wasm', import.meta.url)).then((bytes) => WebAssembly.compile(bytes)));

class Sandbox {
  constructor(api) { this.api = api; this.runs = 0; this.stop = new SharedArrayBuffer(4); this.queue = Promise.resolve(); this.fresh = true; }

  async start() {
    const wasm = await module();
    this.worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { wasm, api: this.api, stop: this.stop },
      // Nothing of DSH goes in: no environment, no arguments, and what the engine prints stays out of DSH's log.
      env: {}, argv: [], execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    this.worker.unref();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the sandbox did not start in time')), START_MS);
      this.worker.once('message', () => { clearTimeout(timer); resolve(); });
      this.worker.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
  }

  // One program at a time; a second one of the same agent waits.
  run(job) { const turn = this.queue.then(() => this.turn(job)); this.queue = turn.catch(() => {}); return turn; }

  async turn({ source, timeoutMs, signal, call, print }) {
    if (signal?.aborted) return { error: { kind: 'stopped' }, floating: 0 };
    clearTimeout(this.idle);
    if (!this.worker) await this.start();
    const id = (this.runs += 1); const { worker } = this;
    const result = await new Promise((resolve) => {
      let last; let over = false; // one timer for a turn, and none that outlives it
      const later = (error, ms) => { clearTimeout(last); last = setTimeout(() => cut(error), ms); };
      const end = (value) => { over = true; clearTimeout(last); worker.off('message', hear); worker.off('error', broken); worker.off('exit', broken); signal?.removeEventListener('abort', halt); resolve(value); };
      const cut = (error) => { if (over) return; if (this.worker === worker) this.drop(); end({ error: { ...error, lost: true }, floating: 0 }); };
      const broken = (error) => { this.worker = null; end({ error: { kind: 'broken', message: String(error?.message || 'the sandbox ended'), lost: true }, floating: 0 }); };
      const halt = () => { Atomics.store(new Int32Array(this.stop), 0, id); worker.postMessage({ type: 'stop', id }); later({ kind: 'stopped' }, GRACE_MS); };
      const hear = (message) => {
        if (message.type === 'print') print(message.text);
        else if (message.type === 'done' && message.id === id) end(message);
        else if (message.type === 'call') Promise.resolve().then(() => call(message.op, message.text)).then((text) => { if (this.worker === worker) worker.postMessage({ type: 'answer', call: message.call, text }); });
      };
      worker.on('message', hear); worker.once('error', broken); worker.once('exit', broken);
      signal?.addEventListener('abort', halt, { once: true });
      later({ kind: 'time' }, timeoutMs + GRACE_MS + 1000);
      worker.postMessage({ type: 'run', id, source, deadline: Date.now() + timeoutMs });
    });
    this.idle = setTimeout(() => this.drop(), IDLE_MS); this.idle.unref();
    return result;
  }

  drop() { clearTimeout(this.idle); const { worker } = this; this.worker = null; if (worker) { worker.removeAllListeners(); worker.on('error', () => {}); worker.terminate(); } }
}

export function createEngine(api) {
  const all = new Map();
  return {
    // job: { source, timeoutMs, signal, call(op, text) -> text, print(text) }
    run(owner, job) { let box = all.get(owner); if (!box) all.set(owner, box = new Sandbox(api)); return box.run(job); },
    has: (owner) => Boolean(all.get(owner)?.worker),
    drop(owner) { all.get(owner)?.drop(); all.delete(owner); },
    close() { for (const box of all.values()) box.drop(); all.clear(); },
  };
}
