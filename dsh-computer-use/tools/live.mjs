// Every tool on a real Windows desktop, through the plugin as DSH registers it.
// The window is the test's own: it stands beside the screens and never takes the
// focus. The clipboard of the user is only read, and not printed.
//
// Usage: node tools/live.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.platform !== 'win32') { console.log('SKIP: Windows only'); process.exit(0); }
const stub = new URL('./dsh-tools-stub.mjs', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === '@deepseek-ai/dsh-tools' ? { url: stub, shortCircuit: true } : next(name, context)) });
const { apply } = await import('../index.js');

const dir = mkdtempSync(join(tmpdir(), 'dsh-cua-live-'));
const program = join(dir, 'window.exe');
writeFileSync(join(dir, 'window.cs'), `using System; using System.Drawing; using System.Windows.Forms;
class Quiet : Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  Quiet(string title) {
    Text = title; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual; Location = new Point(-3000, 100); Size = new Size(640, 300); BackColor = Color.White;
    Controls.Add(new Label { Text = "Ticket 4102", Font = new Font("Arial", 40), Location = new Point(20, 20), AutoSize = true });
    Control deep = this; for (int i = 0; i < 14; i++) { var next = new Panel { Location = new Point(i == 0 ? 300 : 0, i == 0 ? 180 : 0), Size = new Size(200, 60) }; deep.Controls.Add(next); deep = next; }
    deep.Controls.Add(new Button { Text = "Items [3]", AutoSize = true });
    var late = new Timer { Interval = 6000 }; late.Tick += delegate { late.Stop(); Controls.Add(new Button { Text = "Finish", Location = new Point(20, 180) }); }; late.Start();
    var end = new Timer { Interval = 120000 }; end.Tick += delegate { Close(); }; end.Start();
  }
  [STAThread] static void Main(string[] args) { Application.Run(new Quiet(args[0])); }
}`);
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Path '${join(dir, 'window.cs')}' -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly '${program}' -OutputType WindowsApplication`], { windowsHide: true });

const tools = new Map();
const started = [];
const ctx = {
  get: (name) => (name === 'tools' ? { register: (tool) => { tools.set(tool.name, tool); return () => {}; } }
    : name === 'attachments' ? { imageLimits: {}, saveImage: async ({ data }) => ({ attachmentId: 'a', bytes: data.length }) } : undefined),
  effect: (run) => { started.push(run()); return () => {}; },
  inject: (names, run) => { if (names.includes('tools')) run(ctx); return () => {}; },
};
apply(ctx, {});
await Promise.all(started);

const title = `DSH проверка "${process.pid}"`;
const call = (name, args = {}) => tools.get(`computer_${name}`).execute(args);
const size = (file) => { const data = readFileSync(file); return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`; };
let failures = 0;
async function check(label, run, right) {
  const at = Date.now();
  const result = await run();
  const good = right(result);
  if (!good) failures += 1;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${label} (${Date.now() - at} ms)${good ? '' : ` :: ${JSON.stringify(result).slice(0, 300)}`}`);
  return result;
}

let pid = 0;
try {
  const opened = await check('launch, parked, with quotes and Cyrillic in the arguments', () => call('launch', { path: program, args: title.replace(/"/g, '\\"').replace(/^|$/g, '"'), park: true }), (r) => r.ok && /parked off-screen/.test(r.text));
  pid = Number(/pid=(\d+)/.exec(opened.text)?.[1]);
  const target = { window: title };
  // Side by side: the button comes after six seconds, the rest does not wait for it.
  await Promise.all([
    check('wait for a text that comes later', () => call('wait', { ...target, text: 'Finish', timeout: 20000 }), (r) => r.text === 'element-ready:Finish'),
    check('wait finds a deep element, brackets are only brackets', () => call('wait', { ...target, text: 'items [3', timeout: 5000 }), (r) => r.text === 'element-ready:Items [3]'),
    check('the title of the window is not its content', () => call('wait', { ...target, text: 'проверка', timeout: 1500 }), (r) => r.text === 'timeout'),
    check('wait for a window', () => call('wait', { ...target, timeout: 5000 }), (r) => /^window-ready:\d+$/.test(r.text)),
    check('wait ends when the text never comes', () => call('wait', { ...target, text: 'no such text', timeout: 1500 }), (r) => r.text === 'timeout'),
    check('windows', () => call('windows'), (r) => r.ok && r.text.includes(String(pid))),
  ]);
  const picture = join(dir, 'whole.png');
  await Promise.all([
    check('picture of a parked window', () => call('shot', { ...target, path: picture }), (r) => r.ok && r.text === picture && Boolean(r.image)),
    check('picture of a part, by pid', () => call('shot', { pid, x: 10, y: 20, width: 100, height: 50, path: join(dir, 'part.png') }), (r) => r.ok && size(join(dir, 'part.png')) === '100x50'),
    check('no picture of the desktop when the window is not there', () => call('shot', { window: 'no such window', path: join(dir, 'wrong.png') }), (r) => !r.ok && /window not found/.test(r.text) && !existsSync(join(dir, 'wrong.png'))),
    check('record', () => call('record', { ...target, frames: 3, interval: 50, dir: join(dir, 'frames') }), (r) => r.ok && readdirSync(join(dir, 'frames')).length === 3),
  ]);
  await Promise.all([
    check('read text in the picture', () => call('ocr', { path: picture }), (r) => r.ok && /4102/.test(r.text)),
    check('gif', () => call('video', { ...target, frames: 3, interval: 50, format: 'gif', path: join(dir, 'clip.gif') }), (r) => r.ok && Boolean(r.image)),
    check('mp4 with a picture for the chat', () => call('video', { ...target, frames: 3, interval: 50, path: join(dir, 'clip.mp4') }), (r) => r.ok && Boolean(r.image) && existsSync(join(dir, 'clip.mp4'))),
    check('clipboard can be read', () => call('clipboard'), (r) => r.ok),
  ]);
  await check('resize', () => call('window', { ...target, op: 'resize', width: 500, height: 260 }), (r) => r.ok);
  await check('move', () => call('window', { ...target, op: 'move', x: -3000, y: 50 }), (r) => r.ok);
  await check('the window has the new size', () => call('shot', { ...target, path: join(dir, 'after.png') }), (r) => r.ok && size(join(dir, 'after.png')) === '500x260');
} finally {
  if (pid) { try { process.kill(pid); } catch {} await new Promise((done) => setTimeout(done, 500)); }
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `FAIL: ${failures}` : 'PASS: every tool works on a real window');
process.exit(failures ? 1 : 0);
