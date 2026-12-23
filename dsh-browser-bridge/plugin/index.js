// dsh-browser-bridge: browser tools, their skill and the status line for DSH.
//
// One broker serves every agent of this DSH process. It passes on who is asking,
// so an agent never has to name itself or prove what it owns.

import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBroker, BridgeFailure } from './broker.mjs';
import { createStatusReader } from './status.mjs';
import { deadlineFor, renderError, renderResult, renderStatus, TOOLS } from './tools.mjs';

export const inject = [];
export const STATUS_PATH = '/dsh-browser-bridge/status';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(await readFile(path.join(HERE, 'package.json'), 'utf8')).version;
const BUNDLED_SKILL_RANK = 600; // the rank DSH gives to skills that ship with a package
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

async function saveImage(ctx, data) {
  const attachments = ctx.get('attachments');
  if (!attachments || typeof attachments.saveImage !== 'function') throw new BridgeFailure({ code: 'CAPTURE_UNAVAILABLE', message: 'this DSH cannot store pictures', next: 'Read the page with browser_ax or browser_text.' });
  return attachments.saveImage({ data: Buffer.from(data.data, 'base64'), mediaType: data.format === 'jpeg' ? 'image/jpeg' : 'image/png' });
}

const listOf = (value) => (Array.isArray(value) ? value.map(String) : []);

export function createRunner(ctx, broker, config = {}) {
  const policy = { blockedSites: listOf(config.blockedSites), readOnlySites: listOf(config.readOnlySites) };
  return async function run(tool, args, exec) {
    const { tabId, ...rest } = args || {};
    try {
      const owner = agentOf(ctx, exec);
      if (tool.op === 'status') {
        const [status, versions, host] = [await broker.request({ op: 'status', owner }), await broker.versions(), await broker.hostInfo()];
        return { text: renderStatus(status, { plugin: VERSION, extension: versions.extension }, host) };
      }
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

export async function readSkill() {
  const raw = await readFile(path.join(HERE, 'SKILL.md'), 'utf8');
  const [, head, content] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw) || [];
  const field = (name) => { const [, value] = new RegExp(`^${name}: (.+)$`, 'm').exec(head || '') || []; return value ? value.trim().replace(/^"(.*)"$/, '$1') : ''; };
  return { name: field('name'), description: field('description'), content: (content || '').trim() };
}

function registerSkill(ctx) {
  ctx.inject(['skills'], (skillCtx) => {
    const provider = 'dsh-browser-bridge';
    skillCtx.skills.registerProvider(() => ({
      name: provider,
      async list() {
        const { name, description } = await readSkill();
        return {
          candidates: [{
            name, description, invocation: { modelInvocable: true, userInvocable: true }, provider, source: 'bundled', rank: BUNDLED_SKILL_RANK,
            resourceBase: { kind: 'directory', path: HERE.split(path.sep).join('/') }, locator: path.join(HERE, 'SKILL.md'),
          }],
          complete: true,
        };
      },
      async get(candidate) {
        const { rank, locator, ...summary } = candidate;
        return { ...summary, content: (await readSkill()).content };
      },
    }));
  });
}

export function apply(ctx, config = {}) {
  const broker = createBroker({ pipe: config.pipe });
  ctx.effect(() => () => broker.close(), 'dsh-browser-bridge: connection');

  ctx.on('agent/disposed', ({ agent } = {}) => {
    const id = agent && agent.session && agent.session.id;
    // Without a running browser there is nothing to release.
    if (id) broker.request({ op: 'agent.end', args: { agent: id } }).catch(() => {});
  });

  registerSkill(ctx);

  ctx.inject(['webServer'], (webCtx) => {
    const readStatus = createStatusReader(broker);
    webCtx.effect(() => webCtx.get('webServer').register({
      kind: 'exact', path: STATUS_PATH,
      handler: async (req, res) => {
        const ok = req.method === 'GET';
        res.writeHead(ok ? 200 : 405, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(ok ? await readStatus() : { error: 'GET only' }));
      },
    }), 'dsh-browser-bridge: status route');
  });

  ctx.inject(['tools'], async (toolCtx) => {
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
