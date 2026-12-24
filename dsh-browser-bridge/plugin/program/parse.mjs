// Reads the program of an agent before it runs: says where a mistake is, in words that
// help, and makes its variables last until the next program.
//
// Every program runs as the body of one async function. Names that it declares at the
// top become names of the whole sandbox: "const tab" of the first program is still there
// in the third, and declaring it again is no error.

import { parse } from './vendor/acorn/acorn.mjs';

export class ProgramError extends Error {
  constructor(message) { super(message); this.name = 'ProgramError'; }
}

// Names the tool brings itself. A program that takes one of them would lose the tool.
const OWN = new Set(['browser', 'inspect']);
// What a step on a page is called. Written as a statement of its own, it is waited for.
const STEPS = new Set(['click', 'fill', 'type', 'key', 'hover', 'scroll', 'wait', 'dialog', 'goto', 'back', 'forward', 'reload', 'close', 'upload', 'drag', 'release', 'claim', 'download', 'pdf', 'phone', 'record']);

// Reading gives a value; nobody wants the Promise of it.
const READS = new Set(['look', 'all', 'text', 'picture', 'open', 'tabs', 'read', 'history', 'status', 'log', 'requests']);
const isRead = (node) => node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed && READS.has(node.callee.property.name) && node.callee.object.type !== 'Literal';

const placeOf = (code, at) => {
  const before = code.slice(0, at).split('\n');
  return { line: before.length, column: before.at(-1).length, text: code.split('\n')[before.length - 1] ?? '' };
};
// The line and a mark under the spot. Long lines are cut around it.
export function shown(code, line, column) {
  const text = code.split('\n')[line - 1] ?? '';
  const from = column === undefined ? 0 : Math.max(0, column - 60);
  const part = text.slice(from, from + 120);
  return `line ${line}: ${from ? '…' : ''}${part}${text.length > from + 120 ? '…' : ''}${column === undefined ? '' : `\n${' '.repeat(`line ${line}: `.length + (from ? 1 : 0) + column - from)}^`}`;
}

function namesOf(pattern, found = []) {
  if (!pattern) return found;
  if (pattern.type === 'Identifier') found.push(pattern);
  else if (pattern.type === 'ObjectPattern') for (const one of pattern.properties) namesOf(one.type === 'RestElement' ? one.argument : one.value, found);
  else if (pattern.type === 'ArrayPattern') for (const one of pattern.elements) namesOf(one, found);
  else if (pattern.type === 'AssignmentPattern') namesOf(pattern.left, found);
  else if (pattern.type === 'RestElement') namesOf(pattern.argument, found);
  return found;
}

const isStep = (node) => node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed && STEPS.has(node.callee.property.name)
  // "/x/.test(a)" and "list.close()" of the agent's own objects are waited for as well; that does no harm.
  && node.callee.object.type !== 'Literal'
  // rows.fill(0) fills a list, not a form.
  && !(node.callee.property.name === 'fill' && (!node.arguments.length || node.arguments[0].type === 'Literal'));
// "found && tab.click(…)" and "found ? tab.click(…) : …" are steps as well.
const stepsIn = (node) => (isStep(node) ? [node] : node?.type === 'LogicalExpression' ? stepsIn(node.right) : node?.type === 'ConditionalExpression' ? [...stepsIn(node.consequent), ...stepsIn(node.alternate)] : []);

// Walks the whole tree. `inAsync`: whether "await" may stand here.
function walk(node, visit, inAsync) {
  if (!node || typeof node.type !== 'string') return;
  const own = /Function/.test(node.type) ? node.async === true : inAsync;
  visit(node, inAsync);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child, visit, own);
  }
}

export function prepare(code) {
  if (typeof code !== 'string' || !code.trim()) throw new ProgramError('The program is empty. Example: const tab = await browser.open("https://example.com"); inspect(await tab.look());');
  let tree;
  try { tree = parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowHashBang: false }); }
  catch (error) {
    const { line, column } = error.loc || placeOf(code, error.pos ?? 0);
    const what = error.message.replace(/ \(\d+:\d+\)$/, '');
    const text = code.split('\n')[line - 1] ?? '';
    const hint = /^\s*(import|export)\b/.test(text) ? 'There are no modules here: everything a program needs is in "browser".'
      : /'await'|await is only|reserved word 'await'/.test(what) || (/Unexpected token/.test(what) && /\bawait\b/.test(text.slice(0, column + 6))) ? 'await stands in a function that is not async: write "async (…) =>", or use a for loop instead of forEach.'
        : /Unterminated (string|template|regular)/.test(what) ? 'A quote or a bracket is not closed. Put texts with quotes in `…`.'
          : 'Nothing of the program was run. Correct it and send it again.';
    throw new ProgramError(`${what}.\n${shown(code, line, column)}\n${hint}`);
  }

  const edits = []; const early = []; const inner = [];
  const put = (at, text, until = at) => edits.push({ at, until, text });
  const own = (id) => {
    if (!OWN.has(id.name)) return;
    const { line, column } = placeOf(code, id.start);
    throw new ProgramError(`"${id.name}" is the name of the tool itself; give your variable another name.\n${shown(code, line, column)}\nNothing of the program was run.`);
  };

  // "var tab" in a block belongs to the whole program in JavaScript, so it lasts as well.
  const blockVars = new Set();
  const inBlocks = (node, parent) => {
    if (!node || /Function/.test(node.type)) return;
    if (node.type === 'VariableDeclaration' && node.kind === 'var' && parent !== tree) {
      for (const one of node.declarations) for (const id of namesOf(one.id)) { own(id); blockVars.add(id.name); }
      if (/^For/.test(parent.type) && parent.body !== node) put(node.start, '', node.declarations[0].start);
      else {
        put(node.start, 'void (', node.declarations[0].start);
        const closed = code[node.end - 1] === ';';
        put(closed ? node.end - 1 : node.end, ');', node.end);
      }
    }
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === 'string') inBlocks(child, node);
  };
  inBlocks(tree, null);

  for (const node of tree.body) {
    // "use strict" forbids what the names that last are made with.
    if (node.directive) put(node.start, ' '.repeat(node.end - node.start), node.end);
    if (node.type === 'VariableDeclaration') {
      put(node.start, 'void (', node.declarations[0].start);
      for (const one of node.declarations) { namesOf(one.id).forEach(own); if (!one.init) put(one.id.end, ' = undefined'); }
      const closed = code[node.end - 1] === ';';
      put(closed ? node.end - 1 : node.end, ');', node.end);
    } else if (node.type === 'FunctionDeclaration') {
      own(node.id); early.push(node.id.name);
    } else if (node.type === 'ClassDeclaration') {
      own(node.id); put(node.start, `void (${node.id.name} = `); put(node.end, ');');
    }
  }

  walk(tree, (node, inAsync) => {
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'forEach') {
      const [each] = node.arguments;
      let steps = false; walk(each, (inner) => { if (isStep(inner)) steps = true; }, false);
      if (steps) {
        const { line, column } = placeOf(code, node.callee.property.start);
        throw new ProgramError(`forEach does not wait for the steps inside it, so they would run all at once.\n${shown(code, line, column)}\nUse: for (const one of list) { await …; }\nNothing of the program was run.`);
      }
    }
    if (inAsync && node.type === 'ExpressionStatement') for (const step of stepsIn(node.expression)) put(step.start, 'await ');
    // "await browser.tabs()[0]" and "tab.text().includes(…)" ask a Promise for the value it
    // does not have yet. Waiting for something that is no Promise does no harm.
    const waited = !inAsync ? null
      : node.type === 'MemberExpression' && !(!node.computed && ['then', 'catch', 'finally'].includes(node.property.name)) ? node.object
        : node.type === 'VariableDeclarator' ? node.init
          : node.type === 'ForOfStatement' ? node.right : null;
    const printed = inAsync && node.type === 'CallExpression' && node.callee.name === 'inspect' ? node.arguments : [];
    for (const one of [waited, ...printed]) if (isRead(one)) { put(one.start, '(await '); inner.push({ at: one.end, until: one.end, text: ')' }); }
  }, true);

  // A bracket that closes inside comes before one that closes around it.
  edits.unshift(...inner);
  edits.sort((a, b) => a.at - b.at || a.until - b.until);
  let source = ''; let at = 0;
  for (const edit of edits) { source += code.slice(at, edit.at) + edit.text; at = Math.max(at, edit.until); }
  source += code.slice(at);
  const last = tree.body.at(-1);
  return {
    // Everything before the program stands in its first line, so line numbers stay right.
    source: `(async () => { ${[...blockVars].map((name) => `if (!('${name}' in globalThis)) globalThis.${name} = undefined; `).join('')}${early.map((name) => `globalThis.${name} = ${name}; `).join('')}${source}\n})()`,
    // A program that ends in a value and prints nothing forgot inspect(...).
    endsInValue: last?.type === 'ExpressionStatement' && !['AssignmentExpression', 'UpdateExpression'].includes(last.expression.type) ? code.slice(last.start, last.end).replace(/;$/, '') : null,
  };
}
