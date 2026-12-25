// dsh-browser-bridge: browser tools, their skill and the status line for DSH.
//
// One broker serves every agent of this DSH process. It passes on who is asking,
// so an agent never has to name itself or prove what it owns.

import { constants, copyFile, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBroker, BridgeFailure } from './broker.mjs';
import { createCommentDesk } from './comments.mjs';
import { createProgramRunner, PROGRAM_MS } from './program/run.mjs';
import { registerSkill } from './skill.mjs';
import { createStatusReader } from './status.mjs';
import { deadlineFor, renderError, renderResult, renderStatus, TOOLS } from './tools.mjs';

export const inject = [];
export const STATUS_PATH = '/dsh-browser-bridge/status';
export const COMMENTS_PATH = '/dsh-browser-bridge/comments';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(await readFile(path.join(HERE, 'package.json'), 'utf8')).version;
const TOOL_GRACE_MS = 5000; // the bridge answers first, with a better explanation

function agentOf(ctx, exec) {
  const session = exec && exec.agent && exec.agent.session;
  if (!session || typeof session.id !== 'string' || !session.id) {
    throw new BridgeFailure({ code: 'CALLER_UNKNOWN', message: 'DSH did not say which agent is calling', next: 'Call the tool from a normal agent session.' });
  }
  let name;
  try { name = ctx.get('subagents')?.namesOf(exec.agent)?.self; } catch { /* an older DSH has no names */ }
  return { id: session.id, name: name && name !== 'lead' ? name : 'agent' };
}

// Files leave the computer through a web page, so only the working folder counts.
export async function workspaceFiles(files, cwd) {
  if (!Array.isArray(files) || !files.length) throw new BridgeFailure({ code: 'INVALID_ARGUMENT', message: 'files is empty', next: 'Pass paths inside the working folder.' });
  if (!cwd || !path.isAbsolute(cwd)) throw new BridgeFailure({ code: 'CALLER_UNKNOWN', message: 'the session has no working folder' });
  const root = await realpath(cwd);
  return Promise.all(files.map(async (file) => {
    let full;
    try { full = await realpath(path.resolve(root, String(file))); }
    catch { throw new BridgeFailure({ code: 'FILE_NOT_FOUND', message: `there is no file ${file}`, next: 'Check the path; it starts at the working folder.' }); }
    const inside = path.relative(root, full);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !(await stat(full)).isFile()) {
      throw new BridgeFailure({ code: 'FILE_OUTSIDE_WORKSPACE', message: `${file} is not a file in the working folder`, next: 'Copy the file into the working folder, if the user agrees that it is uploaded.' });
    }
    return full;
  }));
}

// Files that a page gives go where the agent works. Nothing there is written over.
const keepFile = {
  async check(name, exec) {
    const cwd = exec.agent.session.header?.cwd;
    if (!cwd || !path.isAbsolute(cwd)) throw new BridgeFailure({ code: 'CALLER_UNKNOWN', message: 'the session has no working folder' });
    const root = await realpath(cwd); const full = path.resolve(root, String(name));
    const outside = () => new BridgeFailure({ code: 'FILE_OUTSIDE_WORKSPACE', message: `${name} is not a place in the working folder` });
    const inside = (file) => { const way = path.relative(root, file); return way && !way.startsWith('..') && !path.isAbsolute(way); };
    if (!inside(full)) throw outside();
    let folder;
    try { folder = await realpath(path.dirname(full)); } catch { throw new BridgeFailure({ code: 'FILE_NOT_FOUND', message: `there is no folder for ${name}` }); }
    if (folder !== root && !inside(folder)) throw outside();
    if (await stat(full).then(() => true, () => false)) throw new BridgeFailure({ code: 'FILE_EXISTS', message: `${name} exists already` });
    return { full, name: path.relative(root, full).split(path.sep).join('/') };
  },
  async copy({ full, name }, from) { await copyFile(from, full, constants.COPYFILE_EXCL); return { path: full, name }; },
  async write({ full, name }, content) { const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'base64'); await writeFile(full, bytes, { flag: 'wx' }); return { path: full, name, size: bytes.length }; },
};

async function saveImage(ctx, data) {
  const attachments = ctx.get('attachments');
  if (!attachments || typeof attachments.saveImage !== 'function') throw new BridgeFailure({ code: 'CAPTURE_UNAVAILABLE', message: 'this DSH cannot store pictures', next: 'Read the page with browser_ax or browser_text.' });
  return attachments.saveImage({ data: Buffer.from(data.data, 'base64'), mediaType: data.format === 'jpeg' ? 'image/jpeg' : 'image/png' });
}

// A setting that protects must never be dropped in silence.
export function siteList(value, name) {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? value.split(/[\s,]+/) : value;
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) throw new Error(`dsh-browser-bridge: ${name} has to be a list of sites, such as [mybank.example]`);
  return list.filter(Boolean);
}

const policyOf = (config) => ({ blockedSites: siteList(config.blockedSites, 'blockedSites'), readOnlySites: siteList(config.readOnlySites, 'readOnlySites') });

async function statusText(broker, owner, policy, accept) {
  const [status, versions, host] = [await broker.request({ op: 'status', owner, policy, accept }), await broker.versions(), await broker.hostInfo()];
  return renderStatus(status, { plugin: VERSION, extension: versions.extension }, host);
}

// The one tool that takes programs.
export const createPrograms = (ctx, broker, config = {}) => {
  const policy = policyOf(config);
  return createProgramRunner({
    broker, policy, deadlineFor,
    ownerOf: (exec) => agentOf(ctx, exec),
    filesOf: (files, exec) => workspaceFiles(files, exec.agent.session.header?.cwd),
    keepFile,
    savePicture: (data) => saveImage(ctx, data),
    // The text was written for the separate tools; a program has a function instead.
    statusText: async (owner, args) => (await statusText(broker, owner, policy, args.accept)).replace(/browser_status \{"accept": "(\w+)"\}/g, 'browser.status("$1")'),
  });
};

export function createRunner(ctx, broker, config = {}) {
  const policy = policyOf(config);
  return async function run(tool, args, exec) {
    const { tabId, ...rest } = args || {};
    try {
      const owner = agentOf(ctx, exec);
      if (tool.op === 'status') return { text: await statusText(broker, owner, policy, rest.accept) };
      if (tool.op === 'upload') rest.files = await workspaceFiles(rest.files, exec.agent.session.header?.cwd);
      const data = await broker.request({ op: tool.op, owner, policy, args: rest, ...(tabId === undefined ? {} : { tabId }) }, {
        signal: exec.signal, acting: tool.kind !== 'read', deadlineMs: deadlineFor(tool.op, rest),
      });
      const image = tool.op === 'shot' ? await saveImage(ctx, data) : undefined;
      return { text: renderResult(tool.op, data, rest), ...(image ? { image } : {}) };
    } catch (error) {
      // DSH marks a thrown error as a failed call; the text is what the agent reads.
      const failure = new Error(renderError(error));
      failure.stack = failure.message;
      throw failure;
    }
  };
}

const OUTPUT = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: { text: { type: 'string', required: true }, image: { type: 'object', additionalProperties: true, properties: {} } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }, ...(value.image ? [{ type: 'image', attachment: value.image }] : [])],
};

async function loadToolsModule(ctx) {
  // A plugin linked from a folder outside the profile does not see DSH packages
  // through a plain import; the DSH loader does.
  const loader = ctx.get('loader');
  if (loader && typeof loader.import === 'function') {
    try { return await loader.import('@deepseek-ai/dsh-tools'); } catch { /* installed from npm: the plain import works */ }
  }
  return import('@deepseek-ai/dsh-tools');
}

const PROGRAM_OUTPUT = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: { text: { type: 'string', required: true }, images: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {} } } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }, ...value.images.map((attachment) => ({ type: 'image', attachment }))],
};

// "script": one tool, browser_run, that takes short programs. "separate": one tool for
// each step. An agent gets one of the two sets, never both: side by side they only make
// it choose, and it chose badly (DESIGN.md).
export function toolSet(config) {
  const wanted = config.tools ?? 'script';
  if (!['script', 'separate'].includes(wanted)) throw new Error(`dsh-browser-bridge: tools is ${JSON.stringify(wanted)}; it can be "script" or "separate"`);
  return wanted;
}

export function apply(ctx, config = {}) {
  const set = toolSet(config);
  const broker = createBroker({ pipe: config.pipe });
  ctx.effect(() => () => broker.close(), 'dsh-browser-bridge: connection');

  ctx.on('agent/disposed', ({ agent } = {}) => {
    const id = agent && agent.session && agent.session.id;
    // Without a running browser there is nothing to release.
    if (id) broker.request({ op: 'agent.end', args: { agent: id } }).catch(() => {});
    if (id) programs?.drop(id);
  });

  let programs = null;
  // The skill explains the separate tools; browser_run carries its own help.
  if (set === 'separate') registerSkill(ctx, 'dsh-browser-bridge');

  ctx.inject(['webServer'], (webCtx) => {
    import('../../bootstrap/loaded-mark.mjs').then((mark) => mark.noteLoaded(), () => { /* not a clone */ });
    const readStatus = createStatusReader(broker);
    webCtx.effect(() => webCtx.get('webServer').register({
      kind: 'exact', path: STATUS_PATH,
      handler: async (req, res) => {
        const ok = req.method === 'GET';
        res.writeHead(ok ? 200 : 405, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(ok ? await readStatus() : { error: 'GET only' }));
      },
    }), 'dsh-browser-bridge: status route');
    // Comments the user made on pages. GET hands out what waits, POST {done: [ids]} says what
    // has reached a message box; only then the extension lets go of it.
    const desk = createCommentDesk(broker, { policy: policyOf(config) });
    webCtx.effect(() => webCtx.get('webServer').register({
      kind: 'exact', path: COMMENTS_PATH,
      handler: async (req, res) => {
        const say = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
        try {
          if (req.method === 'GET') return say(200, { comments: await desk.take() });
          if (req.method !== 'POST') return say(405, { error: 'GET or POST only' });
          let body = '';
          for await (const part of req) { body += part; if (body.length > 20000) return say(413, { error: 'too long' }); }
          await desk.done(JSON.parse(body).done.filter((id) => typeof id === 'string'));
          return say(200, { comments: [] });
        } catch (error) { return say(200, { comments: [], error: String(error.message || error).slice(0, 200) }); }
      },
    }), 'dsh-browser-bridge: comments route');
  });

  if (set === 'script') ctx.inject(['tools'], async (toolCtx) => {
    const [help, { defineTool }] = [await readFile(path.join(HERE, 'program', 'help.txt'), 'utf8'), await loadToolsModule(ctx)];
    programs = await createPrograms(ctx, broker, config);
    const dispose = toolCtx.get('tools').register(defineTool({
      name: 'browser_run', description: help.trim(),
      parameters: {
        code: { type: 'string', required: true, description: 'The JavaScript program; await stands at the top level' },
        description: { type: 'string', description: 'What it does, in a few words; the user sees this' },
      },
      timeoutMs: PROGRAM_MS + 2 * TOOL_GRACE_MS,
      // Programs of one agent share their variables and tabs, so they run one after the other.
      isConcurrencySafe: () => false,
      output: PROGRAM_OUTPUT,
      execute: (args, exec) => programs.run(args, exec),
    }));
    return () => { dispose(); programs.close(); };
  });

  if (set === 'separate') ctx.inject(['tools'], async (toolCtx) => {
    const run = createRunner(ctx, broker, config);
    const { defineTool } = await loadToolsModule(ctx);
    const disposers = TOOLS.map((tool) => toolCtx.get('tools').register(defineTool({
      name: tool.name, description: tool.description, parameters: tool.parameters,
      timeoutMs: 120000 + TOOL_GRACE_MS,
      // Reading may overlap; actions keep the order the agent gave them.
      isConcurrencySafe: () => tool.kind === 'read',
      output: OUTPUT,
      execute: (args, exec) => run(tool, args, exec),
    })));
    return () => { for (const dispose of disposers.reverse()) dispose(); };
  });
}
