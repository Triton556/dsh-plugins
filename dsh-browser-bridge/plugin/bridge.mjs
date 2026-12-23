#!/usr/bin/env node
// Diagnostic client: sends one request to the bridge and prints the answer.
//
//   node bridge.mjs '{"op":"status"}'
//   node bridge.mjs '{"op":"ax","tabId":123,"args":{"query":"save"}}'
//   node bridge.mjs '{"op":"shot","tabId":123}' --out=page.png
//
// DSH_BRIDGE_PIPE=dsh-browser-bridge-dev talks to the dev bridge.

import { readFileSync, writeFileSync } from 'node:fs';
import { createBroker } from './broker.mjs';

const argument = process.argv.slice(2).find((item) => !item.startsWith('--')) || (process.stdin.isTTY ? '' : readFileSync(0, 'utf8'));
const out = process.argv.slice(2).find((item) => item.startsWith('--out='))?.slice(6);
let message;
try { message = JSON.parse(argument); } catch { /* reported below */ }
if (!message || typeof message.op !== 'string') {
  console.error('usage: node bridge.mjs \'{"op":"status"}\' [--out=file]');
  process.exit(2);
}
const broker = createBroker();
try {
  const data = message.op === 'host.info' ? await broker.hostInfo() : await broker.request({ args: {}, ...message }, { deadlineMs: 60000 });
  if (out && data.data) { writeFileSync(out, Buffer.from(data.data, 'base64')); data.data = `written to ${out}`; }
  console.log(JSON.stringify({ ok: true, data }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: { code: error.code, message: error.message, next: error.next } }, null, 2));
  process.exitCode = 1;
} finally { broker.close(); }
