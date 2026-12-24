// One sandbox: a small JavaScript engine (QuickJS) inside WebAssembly, in a thread of its
// own. The engine can ask the outside for the time, for random numbers and for the calls
// below. It has no files, no network and no processes, because nothing hands them in.
//
// Messages in:  run { id, source, deadline }, answer { call, text }, stop { id }
// Messages out: ready, call { call, op, text }, print { text }, done { id, error?, floating, lost }

import { parentPort, workerData } from 'node:worker_threads';
import { QuickJS } from './vendor/quickjs/index.js';

const MEMORY = 128 * 1024 * 1024;
// Below what WebAssembly itself has, so that endless recursion is an error of the program
// and not the end of the engine.
const STACK = 192 * 1024;
const { wasm, api, stop } = workerData;
const stopped = new Int32Array(stop);

let running = null; // { id, deadline, finish, closed }
let rest = Infinity; // until when work that an ended program left behind may run out
let calls = 0;
const open = new Map(); // calls and timers that the program waits for

const vm = await QuickJS.create({
  wasm, memoryLimit: MEMORY, maxStackSize: STACK,
  interruptHandler: () => (running ? Atomics.load(stopped, 0) === running.id || Date.now() > running.deadline : Date.now() > rest),
});

// A program that has ended, or that ends with an error, begins nothing new: not in a loop
// that ran beside the one that failed, and not in what was left behind when it was cut off.
const ended = () => !running || running.closed;
const never = () => vm.newPromise().handle;
const wait = (what) => { const deferred = vm.newPromise(); const id = (calls += 1); open.set(id, { deferred, what }); return { id, handle: deferred.handle }; };
const settle = (id, text) => {
  const entry = open.get(id); if (!entry) return;
  open.delete(id);
  if (entry.timer) clearTimeout(entry.timer);
  const value = vm.newString(text); entry.deferred.resolve(value); value.dispose();
  pump();
};
const give = (name, fn) => { const handle = vm.newFunction(name, fn); vm.setProp(vm.global, name, handle); handle.dispose(); };

give('__call', (op, text) => {
  if (ended()) return never();
  const { id, handle } = wait('call');
  parentPort.postMessage({ type: 'call', call: id, op: op.toString(), text: text.toString() });
  return handle;
});
give('__print', (text) => { parentPort.postMessage({ type: 'print', text: text.toString() }); return vm.undefined; });
give('__pause', (ms) => {
  if (ended()) return never();
  const { id, handle } = wait('timer');
  open.get(id).timer = setTimeout(() => settle(id, ''), Math.min(Math.max(0, ms.toNumber() || 0), 120000));
  return handle;
});
vm.evalCode(api, 'browser').dispose();

function pump() {
  try { vm.executePendingJobs(); } catch (error) { if (error instanceof WebAssembly.RuntimeError) throw error; /* else interrupted; the program is told below */ }
  if (running && !running.settled) {
    if (Atomics.load(stopped, 0) === running.id) return running.finish({ kind: 'stopped' });
    if (Date.now() > running.deadline) return running.finish({ kind: 'time' });
    // Give the promise of the program its turn before deciding that nothing will come.
    setImmediate(() => { if (running && !running.settled && !open.size && !vm.hasPendingJob()) running.idle(); });
  }
  return undefined;
}

const described = (handle) => {
  const read = (key) => { const prop = handle.getProp(key); const text = vm.typeof(prop) === 'undefined' ? '' : prop.toString(); prop.dispose(); return text; };
  if (vm.typeof(handle) !== 'object') return { kind: 'thrown', message: handle.toString() };
  return { kind: 'error', name: read('name'), code: read('code'), message: read('message'), stack: read('stack') };
};

// Refusals that no line of the program received (api.js keeps them).
function lostSteps() {
  try { const handle = vm.evalCode('__lost()', 'end'); const text = handle.toString(); handle.dispose(); return text; }
  catch (error) { if (error instanceof WebAssembly.RuntimeError) throw error; return ''; }
}

function run({ id, source, deadline }) {
  // What a program that was cut off left in the queue ends here, before the next one begins.
  rest = Date.now() + 200;
  if (vm.hasPendingJob()) pump();
  rest = Infinity;
  let promise;
  let floating = 0;
  const finish = (error) => {
    if (running?.id !== id) return;
    running.settled = true;
    clearTimeout(running.timer);
    // What a finished program still waits for is never answered. Otherwise a program that
    // was cut off would wake up later and go on pressing.
    for (const entry of open.values()) clearTimeout(entry.timer);
    open.clear();
    running = null;
    parentPort.postMessage({ type: 'done', id, floating, lost: error ? '' : lostSteps(), ...(error ? { error } : {}) });
  };
  // The program has ended, but steps are under way that it did not wait for: see them
  // through, so that their outcome is known. After an error nothing new begins.
  const end = (error) => {
    if (running?.id !== id) return;
    if (error) { running.closed = true; for (const [key, entry] of open) if (entry.what === 'timer') { clearTimeout(entry.timer); open.delete(key); } }
    const calls = [...open.values()].filter((entry) => entry.what === 'call').length;
    if (!calls) { finish(error); return; }
    if (!error) floating = calls;
    running.idle = () => finish(error);
  };
  running = { id, deadline, finish, idle: () => finish({ kind: 'stuck' }), settled: false };
  running.timer = setTimeout(() => finish({ kind: 'time' }), Math.max(1, deadline - Date.now()) + 50);
  try { promise = vm.evalCode(source, 'program'); }
  catch (error) { if (error instanceof WebAssembly.RuntimeError) throw error; return finish(Date.now() > deadline ? { kind: 'time' } : Atomics.load(stopped, 0) === id ? { kind: 'stopped' } : { kind: 'error', name: error.name, message: error.message, stack: error.stack }); }
  vm.resolvePromise(promise).then((result) => {
    promise.dispose();
    if ('error' in result) { const error = described(result.error); result.error.dispose(); return end(/interrupted/.test(error.message) && Date.now() > deadline ? { kind: 'time' } : /interrupted/.test(error.message) ? { kind: 'stopped' } : error); }
    result.value.dispose(); return end(null);
  }, (error) => finish({ kind: 'error', name: 'Error', message: String(error?.message || error) }));
  return pump();
}

parentPort.on('message', (message) => {
  if (message.type === 'run') run(message);
  else if (message.type === 'answer') settle(message.call, message.text);
  else if (message.type === 'stop' && running?.id === message.id) running.finish({ kind: 'stopped' });
});
parentPort.postMessage({ type: 'ready' });
