// Offers the SKILL.md next to this file to DSH, so the instructions always match
// the installed version of the plugin. The three plugins carry the same file.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RANK = 600; // the rank DSH gives to skills that ship with a package

export async function readSkill() {
  const raw = await readFile(path.join(HERE, 'SKILL.md'), 'utf8');
  const [, head, content] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw) || [];
  const field = (name) => { const [, value] = new RegExp(`^${name}: (.+)$`, 'm').exec(head || '') || []; return value ? value.trim().replace(/^"(.*)"$/, '$1') : ''; };
  return { name: field('name'), description: field('description'), content: (content || '').trim() };
}

export function registerSkill(ctx, provider) {
  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.skills.registerProvider(() => ({
      name: provider,
      async list() {
        const { name, description } = await readSkill();
        return {
          candidates: [{
            name, description, invocation: { modelInvocable: true, userInvocable: true }, provider, source: 'bundled', rank: RANK,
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
