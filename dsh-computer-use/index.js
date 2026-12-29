// dsh-computer-use: first-class desktop control tools for DSH.
//
// Every tool answers { ok, text }; screenshots and clips also carry an inline
// attachment so the chat can show the picture without a second tool call.
import { appendFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerSkill } from './skill.mjs';

export const inject = [];

// ---------------------------------------------------------------- inline media
// A tool result shows an image only when it carries an attachment reference, the
// same way the core read_image tool does: commit the bytes to the attachment
// store, then return { type: 'image', attachment } from render().
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

function mediaTypeOf(filePath) {
  return IMAGE_TYPES[String(extname(filePath)).toLowerCase()] || null;
}

function positiveLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function downscale(filePath, limits) {
  // Fit both sides and the pixel budget. A bytes-only rejection may already be
  // within both bounds; still reduce the raster rather than retrying it unchanged.
  const pixels = positiveLimit(limits.maxImagePixels, 1600 ** 2);
  const side = Math.min(positiveLimit(limits.maxImageDimension, 1600), 1600, pixels);
  const ratio = `min(0.875,min(${side}/max(iw,ih),sqrt(${pixels}/(iw*ih))))`;
  const target = join(tmpdir(), `dsh-cua-attachment-${randomUUID()}.png`);
  try {
    execFileSync('ffmpeg', ['-n', '-loglevel', 'error', '-i', filePath,
      '-vf', `scale='max(1,trunc(iw*${ratio}))':'max(1,trunc(ih*${ratio}))'`,
      '-frames:v', '1', target], { timeout: 20000, windowsHide: true });
    return existsSync(target) ? target : null;
  } catch (error) {
    try { unlinkSync(target); } catch {}
    return null;
  }
}

async function attachImage(ctx, filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const mediaType = mediaTypeOf(filePath);
    if (!mediaType) return null;
    const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : null;
    if (!attachments || typeof attachments.saveImage !== 'function') return null;
    const limits = attachments.imageLimits || {};
    const save = (path) => attachments.saveImage({ data: readFileSync(path), mediaType });
    try {
      const ref = await save(filePath);
      return ref ? { ...ref } : null;
    } catch (error) {
      const message = String(error && error.message || error);
      const tooBig = /TOO_LARGE|TOO_MANY_PIXELS|DIMENSION_TOO_LARGE|too large|exceeds/i.test(message);
      if (!tooBig || mediaType !== 'image/png') throw error;
      const smaller = downscale(filePath, limits);
      if (!smaller) throw error;
      try {
        const ref = await save(smaller);
        return ref ? { ...ref } : null;
      } finally {
        try { unlinkSync(smaller); } catch {}
      }
    }
  } catch (error) {
    console.warn('[dsh-computer-use] image attach failed:', String(error && error.message || error).slice(0, 200));
    return null;
  }
}

// ------------------------------------------------------------------ system prompt
const CUA_PROMPT = [
  'Computer use: the built-in `cua_run_code` (DSH Settings -> Computer use) works in desktop apps.',
  'The computer_* tools add what it lacks and send no clicks or keys. Skill',
  'computer-use-complements has recipes.',
  '',
  'Choose by target:',
  '1. Native apps -> `cua_run_code` (background accessibility tree, invoke, setValue).',
  '2. Web pages in the user\'s Chrome -> `browser_*` tools.',
  '3. OCR, recording, clipboard, off-screen launch, pictures of covered windows, moving a window,',
  '   waiting for a window -> computer_* tools.',
  '',
  'When background input has no effect in an app, use `useSystemInput: true` in `cua_run_code`. DSH',
  'asks the user at the first such call of a chat; later ones move the real mouse at once, so ask',
  'in the chat before. If they refuse, nobody answers, or the option is missing, say what is left to',
  'do and go on without it. Never send clicks or keys from a shell script instead.',
  '',
  'Prefer shell/file tools whenever they can do the job. If the only way is the GUI, say so',
  'briefly and offer to do it instead of silently refusing.',
].join('\n');

// ------------------------------------------------------------------- catalogue
export const TOOLS = [
  {
    name: 'computer_windows',
    description: 'List top-level windows with pid, process, title, size and hwnd (for computer_shot/record/video/window targets). For controlling native apps use cua_run_code.',
    parameters: {},
    run: () => ({ action: 'windows' })
  },
  {
    name: 'computer_shot',
    description: 'Screenshot a window or the screen. method "print" captures the window even when it is covered by other apps (Chromium/Electron supported); "screen" copies visible pixels. For a crop, supply both positive width and height (x and y default to 0). The image is attached to the result, so it appears in the chat.',
    parameters: {
      window: { type: 'string', description: 'Window title or process name substring' },
      pid: { type: 'integer', description: 'Target this process id instead of a title' },
      path: { type: 'string', description: 'Output PNG path (absolute recommended)' },
      method: { type: 'string', enum: ['print', 'screen'], description: 'print = occlusion-proof window render' },
      x: { type: 'integer', description: 'Region left, window-relative' },
      y: { type: 'integer', description: 'Region top, window-relative' },
      width: { type: 'integer', description: 'Region width' },
      height: { type: 'integer', description: 'Region height' }
    },
    run: (a) => ({ action: 'shot', window: a.window, processId: a.pid, path: a.path, method: a.method || 'print', x: a.x, y: a.y, width: a.width, height: a.height })
  },
  {
    name: 'computer_wait',
    description: 'Wait for a window, or with text for an element in that window; returns window-ready, element-ready or timeout instead of polling screenshots.',
    parameters: {
      window: { type: 'string', description: 'Window title substring' },
      text: { type: 'string', description: 'Name of an element in the window, or a part of it' },
      timeout: { type: 'integer', description: 'Timeout in ms, default 8000, at most 25000' }
    },
    run: (a) => ({ action: 'wait', window: a.window, text: a.text, timeout: a.timeout })
  },
  {
    name: 'computer_clipboard',
    description: 'Read the clipboard, or set it when text is given. A quick way to pull text out of a console or field.',
    parameters: { text: { type: 'string', description: 'Text to put on the clipboard' } },
    run: (a) => ({ action: 'clipboard', text: a.text })
  },
  {
    name: 'computer_window',
    description: 'Window control: move, resize, min, max, normal (also clears always-on-top), topmost, untopmost, park (off every monitor) and unpark.',
    parameters: {
      window: { type: 'string' },
      pid: { type: 'integer', description: 'Target this process id' },
      op: { type: 'string', enum: ['move', 'resize', 'min', 'max', 'normal', 'topmost', 'untopmost', 'park', 'unpark'], description: 'Operation' },
      x: { type: 'integer' },
      y: { type: 'integer' },
      width: { type: 'integer' },
      height: { type: 'integer' }
    },
    run: (a) => ({ action: 'window', window: a.window, processId: a.pid, op: a.op || 'normal', x: a.x, y: a.y, width: a.width, height: a.height })
  },
  {
    name: 'computer_launch',
    description: 'Start an application. park: true keeps it out of the way (Chromium gets --window-position=-6000,-6000, other apps are moved off-screen), so it never covers the users work.',
    parameters: {
      path: { type: 'string', description: 'Executable path' },
      args: { type: 'string', description: 'Command line arguments' },
      timeout: { type: 'integer', description: 'Window wait timeout ms' },
      park: { type: 'boolean', description: 'Launch silently off-screen' }
    },
    run: (a) => ({ action: 'launch', path: a.path, launchArgs: a.args, timeout: a.timeout, park: a.park })
  },
  {
    name: 'computer_record',
    description: 'Save a frame sequence of a window into a folder (occlusion-proof PNG frames) and return the directory.',
    parameters: {
      window: { type: 'string' },
      pid: { type: 'integer', description: 'Target this process id' },
      frames: { type: 'integer', description: 'Frame count, default 10' },
      interval: { type: 'integer', description: 'Delay between frames ms' },
      dir: { type: 'string', description: 'Output directory' }
    },
    run: (a) => ({ action: 'record', method: 'print', window: a.window, processId: a.pid, frames: a.frames, interval: a.interval, path: a.dir })
  },
  {
    name: 'computer_video',
    description: 'Record a short clip of a window. Frames come from PrintWindow, so a covered Chromium/Electron window still records correctly. format "gif" produces an animated gif that the chat shows inline; mp4 returns the clip path plus a poster frame.',
    parameters: {
      window: { type: 'string' },
      pid: { type: 'integer', description: 'Target this process id' },
      frames: { type: 'integer', description: 'Frame count, default 30' },
      interval: { type: 'integer', description: 'Delay between frames ms (sets fps)' },
      path: { type: 'string', description: 'Optional output path; extension must match format (.mp4 or .gif)' },
      format: { type: 'string', enum: ['mp4', 'gif'], description: 'mp4 (default) or an animated gif' }
    },
    run: (a) => ({ action: 'video', method: 'print', window: a.window, processId: a.pid, frames: a.frames, interval: a.interval, path: a.path, format: a.format || 'mp4' })
  },
  {
    name: 'computer_ocr',
    description: 'Read text from an image with the Windows OCR engine (offscreen canvas, video frames, games). No network involved.',
    parameters: { path: { type: 'string', description: 'PNG/JPEG path' } },
    run: (a) => ({ action: 'ocr', path: a.path })
  },
];

// ---------------------------------------------------------------------- wiring
export function apply(ctx, config = {}) {
  ctx.inject?.(['webServer'], () => { import('../bootstrap/loaded-mark.mjs').then((mark) => mark.noteLoaded(), () => { /* not a clone */ }); });
  // The tools service may not exist yet when the bundle applies; cordis injects it
  // and calls us once it does (same pattern as dsh-artifact-panes).
  if (typeof ctx.inject !== 'function') {
    console.warn('[dsh-computer-use] ctx.inject unavailable; nothing registered');
    return () => {};
  }
  // The engine is PowerShell over Windows APIs. Elsewhere the built-in
  // cua_run_code does the work, and tools that cannot run would only mislead.
  if (process.platform !== 'win32') return () => {};
  registerSkill(ctx, 'dsh-computer-use');
  // Tell every new session what these tools are for, and when to ask first.
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['systemPrompt'], (promptCtx) => {
        try {
          promptCtx.effect(() => {
            const prompt = typeof promptCtx.get === 'function' ? promptCtx.get('systemPrompt') : null;
            if (!prompt || typeof prompt.section !== 'function') return () => {};
            const dispose = prompt.section({ name: 'tool:computer-use', order: 120, text: CUA_PROMPT });
            return () => { try { if (typeof dispose === 'function') dispose(); } catch (error) {} };
          }, 'dsh-computer-use: system prompt');
        } catch (error) {
          console.warn('[dsh-computer-use] system prompt section failed:', String(error && error.message || error).slice(0, 160));
        }
        return () => {};
      });
    } catch (error) {}
  }

  ctx.inject(['tools'], (toolCtx) => {
    const disposers = [];
    toolCtx.effect(() => {
      const tools = typeof toolCtx.get === 'function' ? toolCtx.get('tools') : null;
      if (!tools || typeof tools.register !== 'function') {
        console.warn('[dsh-computer-use] tools service unavailable');
        return () => {};
      }
      return import('@deepseek-ai/dsh-tools').then((mod) => {
        const defineTool = mod.defineTool;
        if (typeof defineTool !== 'function') throw new Error('defineTool missing');

        for (const spec of TOOLS) {
          disposers.push(tools.register(defineTool({
            name: spec.name,
            description: spec.description,
            parameters: spec.parameters,
            timeoutMs: 120000,
            isConcurrencySafe: () => false,
            output: {
              schema: {
                // The host value-schema DSL rejects `required` and demands an
                // explicit `additionalProperties` flag. `image` is the inline
                // attachment the chat renders.
                type: 'object',
                additionalProperties: false,
                properties: {
                  ok: { type: 'boolean' },
                  text: { type: 'string' },
                  image: { type: 'object', additionalProperties: true, properties: {} }
                }
              },
              render: (_args, value) => {
                const blocks = [{ type: 'text', text: String(value && value.text || '') }];
                if (value && value.image && value.image.attachmentId) blocks.push({ type: 'image', attachment: value.image });
                return blocks;
              }
            },
            execute: async (args) => {
              if (spec.name === 'computer_shot' &&
                  [args.x, args.y, args.width, args.height].some(value => value !== undefined) &&
                  (!Number.isInteger(args.width) || args.width <= 0 ||
                   !Number.isInteger(args.height) || args.height <= 0)) {
                return { ok: false, text: 'INVALID_REGION: provide both positive width and height for a crop. No screenshot taken.' };
              }
              const { engine } = await import('./tools/engine.mjs');
              const engineArgs = {};
              for (const [key, value] of Object.entries(spec.run(args || {}))) {
                engineArgs[key.charAt(0).toUpperCase() + key.slice(1)] = value;
              }
              const result = await engine(engineArgs);
              try {
                if (result.ok && (spec.name === 'computer_shot' || spec.name === 'computer_video')) {
                  const produced = spec.name === 'computer_shot'
                    ? result.text.trim()
                    : ((result.text.match(/^video: (.+\.(?:mp4|gif)) \(\d+(?:[.,]\d+)? KB, \d+ frames @ \d+ fps, (?:mp4|gif)\)$/im) || [])[1] || '');
                  // An mp4 cannot be shown inline, so attach its poster frame; a gif
                  // (animated) is attached as-is, like a screenshot.
                  const image = await attachImage(toolCtx, produced.replace(/\.mp4$/i, '.png'));
                  if (image) return { ok: true, text: result.text, image };
                }
              } catch (error) {}
              return result;
            }
          })));
        }
        // Boot receipt: after a restart this line proves the host registered the
        // tools, without needing a UI inspection.
        try {
          appendFileSync(`${tmpdir()}/dsh-computer-use.log`, `${new Date().toISOString()} pid=${process.pid} registered ${TOOLS.length} tools\n`);
        } catch (error) {}
        console.info(`[dsh-computer-use] registered ${TOOLS.length} tools`);
        return () => { for (const dispose of disposers.splice(0).reverse()) { try { dispose(); } catch {} } };
      }).catch((error) => {
        console.warn('[dsh-computer-use] tool registration failed:', String(error && error.message || error).slice(0, 300));
      });
    }, 'dsh-computer-use: tools');

    // Disposal is owned by the injection: cordis releases the tools when the
    // scope goes away.
    return () => { for (const dispose of disposers.reverse()) { try { dispose(); } catch (error) {} } };
  });
}
