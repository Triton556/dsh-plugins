// Pages in a real Chrome: node test/page-chrome.mjs
//
// The parts that touch a page, seat.js in the panel and keeper.js inside, with the same policy
// and sandbox as in DSH. Presses and letters are real input of the browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { startChrome, sleep } from '../../dsh-browser-bridge/test/support/chrome.mjs';

const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const client = read('client.js');
const policy = client.slice(client.indexOf('/* csp:begin */'), client.indexOf('/* csp:end */'));
const keeper = /^const ARTIFACT_KEEPER_TAG = (.*);$/m.exec(client)[1];
const dispatcher = JSON.parse(/^const ARTIFACT_TOOLS_DISPATCHER_SOURCE = (.*);$/m.exec(client)[1]);
const picker = client.slice(client.indexOf('function dshCommentPicker(config)'), client.indexOf('const PICKER_CONFIG')).trim();
const inPage = (code) => JSON.stringify(code).replace(/<\/script/g, '<\\/script');
const PANEL = `<!doctype html><meta charset=utf-8><style>body{margin:0}#box{position:relative;width:600px;height:400px;overflow:hidden}.dap-frame{position:absolute;inset:0;width:100%;height:100%;border:0}</style><div id=box></div><script type=module>
import { createSeat } from '/seat.js';
import { FrameRegistry } from '/tools/client.js';
${policy}
const KEEPER = ${keeper.replace(/<\/script/g, '<\\/script')};
const log = window.log = []; let count = 0; window.least = 9;
window.seat = createSeat(box, { policy: CSP, told: (data) => log.push(data), hear: (data) => log.push({ type: 'page says', data }), shown: (frame) => { log.push({ type: 'shown', frame: !!frame }); if (frame && window.agent) lease = agent.attach({ sessionId: 's', tabId: 't', path: 'artifacts/a.html', iframe: frame }); }, left: (again) => log.push({ type: 'left', again }), mixed: () => log.push({ type: 'mixed' }) });
// The tools of the agent, as the panel joins them to the page that is shown.
window.agent = null; window.lease = null;
window.tool = async (name, args = {}) => { const id = String(Math.random()); for (let i = 0; i < 40 && !agent.frames.get('t')?.ready; i += 1) await new Promise((done) => setTimeout(done, 25)); const { ok, data, error } = await agent.execute({ id, name, sessionId: 's', deadline: Date.now() + 3000, args: { target: { tabId: 't', documentId: lease.documentId }, ...args } }); return { ok, data, error }; };
window.withAgent = () => { agent = new FrameRegistry(window); };
const scriptTag = (code) => '<script>' + code.replace(/<\\/script/gi, '<\\\\/script') + '<' + '/script>';
const TOOLS = scriptTag('(' + ${inPage(picker)} + ')({"hint":"h"});') + scriptTag(${inPage(dispatcher)});
window.show = (html, keep = 'all') => seat.show(URL.createObjectURL(new Blob([withCsp(new TextEncoder().encode(html), KEEPER + TOOLS)], { type: 'text/html; charset=utf-8' })), keep);
// The smallest number of pages that could be seen at any moment.
window.watch = () => { least = 9; const look = () => { least = Math.min(least, [...box.children].filter((one) => one.style.visibility !== 'hidden').length); requestAnimationFrame(look); }; look(); };
</script>`;
const server = http.createServer((request, response) => {
  const tool = /^\/tools\/(client|contracts)\.js$/.exec(request.url);
  const file = tool ? [read(`tools/${tool[1]}.js`), 'text/javascript'] : { '/': [PANEL, 'text/html'], '/seat.js': [read('parts/seat.js'), 'text/javascript'], '/away': ['<h1>A foreign site</h1><script>parent.postMessage({ type: "dsh-page-here" }, "*", [new MessageChannel().port1])</script>', 'text/html'] }[request.url];
  response.writeHead(file ? 200 : 404, { 'content-type': `${file ? file[1] : 'text/plain'}; charset=utf-8` }); response.end(file ? file[0] : '');
});
await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
const base = `http://127.0.0.1:${server.address().port}`;
const chrome = await startChrome();

const cases = [];
const it = (name, run) => cases.push({ name, run });
async function panel() {
  const { targetId } = await chrome.cdp('Target.createTarget', { url: `${base}/`, newWindow: true, width: 700, height: 600 });
  const { sessionId } = await chrome.cdp('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => chrome.cdp(method, params, sessionId);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const run = async (expression, contextId) => { const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }); if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text); return result.value; };
  const until = async (expression, what) => { for (let i = 0; i < 240; i += 1) { if (await run(`Boolean(${expression})`).catch(() => false)) return; await sleep(50); } throw new Error(`waited in vain for ${what || expression}`); };
  await until('window.seat');
  // The page runs in a process of its own. Its answer comes by the way that an artifact has.
  const ask = async (code) => run(`new Promise((done) => { const id = Math.random(); addEventListener('message', function hear(e) { if (e.data?.probe === id) { removeEventListener('message', hear); done(e.data.value); } }); [...box.children].find((one) => one.style.visibility !== 'hidden')?.contentWindow.postMessage({ probe: id, code: ${JSON.stringify(code)} }, '*'); setTimeout(() => done('no answer'), 2000); })`);
  const mouse = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(120); };
  // Every version has its number, so that a page is known when it is there.
  let version = 0;
  const start = async (html, keep = 'all') => { version += 1; await run(`void show(${JSON.stringify(`${PROBE}<meta name=v content=${version}>${html}`)}, ${JSON.stringify(keep)})`); return version; };
  const there = async (n) => { for (const end = Date.now() + 12000; Date.now() < end;) { if (await ask('document.readyState === "complete" && document.querySelector("meta[name=v]")?.content') === String(n)) return; await sleep(50); } throw new Error(`version ${n} never came`); };
  // What needs a moment on a busy computer: asked again until it is right, for twelve seconds.
  const soon = async (code, right) => { let value; for (const end = Date.now() + 12000; Date.now() < end;) { value = await ask(code); try { assert.deepEqual(value, right); return; } catch { await sleep(50); } } assert.deepEqual(value, right); };
  return {
    run, until, ask, soon, mouse, key: async (key, code, modifiers = 0) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers, ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}) }); await sleep(100); }, cdp,
    start, there,
    show: async (html, keep) => there(await start(html, keep)),
    // A page that has just been drawn may not take a press yet.
    press: async (selector) => {
      const presses = () => run('log.filter((one) => one.type === "dsh-page-press" && !one.again).length');
      const before = await presses();
      for (let i = 0; i < 20; i += 1) {
        const [x, y] = await ask(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        await mouse(x, y);
        for (let k = 0; k < 6; k += 1) { if (await presses() !== before) return; await sleep(40); }
      }
      throw new Error(`no press on ${selector}`);
    },
    type: (text) => cdp('Input.insertText', { text }),
    heard: (type) => run(`log.filter((one) => one.type === ${JSON.stringify(type)})`),
    close: () => chrome.cdp('Target.closeTarget', { targetId }),
  };
}
// Only for the test: runs what the panel asks. One line, so the numbers of lines stay right.
const PROBE = '<!doctype html><script>addEventListener("message",(e)=>{if(e.data.probe)parent.postMessage({probe:e.data.probe,value:eval(e.data.code)},"*")})</script>';
const long = (n, intro = '') => `<title>Long</title>${intro}${Array.from({ length: n }, (_, i) => `<h2>Part ${i + 1}</h2><p style="height:300px">Text ${i + 1}</p>`).join('')}`;

it('a new version keeps the place, though the text above has grown, and nothing flashes', async () => {
  const user = await panel();
  await user.show(long(20));
  await user.ask('document.querySelectorAll("h2")[11].scrollIntoView(); scrollBy(0, 7)');
  const seen = () => user.ask('Math.round(document.querySelectorAll("h2")[11].getBoundingClientRect().top)');
  const before = await seen();
  await user.run('watch()');
  await user.show(long(20, '<p style="height:900px">A new beginning</p>'));
  assert.equal(await seen(), before);
  assert.equal(await user.ask('document.body.innerText.includes("A new beginning")'), true);
  assert.equal(await user.run('least'), 1, 'there was a page to see at every moment');
  await user.until('box.children.length === 1', 'the old page to go');
  await user.show(long(3), 'nothing');
  assert.equal(await user.ask('scrollY'), 0, 'another page starts at its top');
  await user.close();
});

it('a new version keeps what the user filled in, and nothing that the page did', async () => {
  const user = await panel();
  const form = (n) => `<p>Version ${n}</p><label>Name <input id=name></label><label><input type=checkbox id=tick> Yes</label><select id=pick><option>a<option>b</select><input id=page><details><summary>More</summary><p>Inside</p></details><p id=seen></p><script>page.value='by the page ${n}';name.oninput=()=>{seen.textContent='Hello '+name.value}</script>`.replaceAll('name.', 'document.getElementById("name").');
  await user.show(form(1));
  await user.press('#name'); await user.type('Anna');
  await user.press('#tick'); await user.press('summary'); await user.press('#name');
  await sleep(1600); // not in the middle of a word
  await user.show(form(2));
  // The cursor comes a few frames after the page: nothing hidden can take the focus.
  await user.soon('document.activeElement.id', 'name');
  assert.deepEqual(await user.ask('[document.querySelector("p").textContent, document.getElementById("name").value, tick.checked, document.querySelector("details").open, page.value, seen.textContent, document.activeElement.id]'),
    ['Version 2', 'Anna', true, true, 'by the page 2', 'Hello Anna', 'name']);
  await user.type('!');
  assert.equal(await user.ask('document.getElementById("name").value'), 'Anna!', 'one can type on');
  await sleep(1600);
  await user.show(form(3), 'place');
  assert.equal(await user.ask('document.getElementById("name").value'), '', 'Reload starts the page anew');
  await user.close();
});

it('a new version waits until the user has stopped typing', async () => {
  const user = await panel();
  await user.show('<input id=a>one');
  await user.press('#a'); await user.type('x');
  const two = await user.start('<input id=a>two');
  let at = Date.now(); let pause = 0;
  for (const letter of 'yyyyyyy') { await sleep(90); await user.type(letter); pause = Math.max(pause, Date.now() - at); at = Date.now(); }
  const seen = await user.ask('document.body.innerText');
  if (Math.max(pause, Date.now() - at) < 1000) assert.match(seen, /one/); // on a busy computer the test itself makes pauses
  await user.there(two);
  assert.deepEqual(await user.ask('[document.body.innerText.trim(), a.value]'), ['two', 'xyyyyyyy']);
  await user.close();
});

it('what goes wrong in a page is told, with the right line', async () => {
  const user = await panel();
  await user.show(`\n<img src=beside.png><script src="https://cdn.example/chart.js"></script>\n<script>\nsetTimeout(() => { nowhere.x() });\nPromise.reject(new Error('late'));\nconsole.error('careful', { a: 1 });\nfor (let i = 0; i < 3; i += 1) setTimeout(() => { throw new Error('again') });\n</script>`);
  await user.until('Math.max(0, ...log.filter((one) => one.type === "dsh-page-problems").map((one) => one.problems.length)) >= 6', 'six problems');
  const { problems } = (await user.heard('dsh-page-problems')).sort((a, b) => a.problems.length - b.problems.length).at(-1);
  const has = (kind, text) => problems.find((one) => one.kind === kind && one.text.includes(text));
  assert.equal(has('script', 'nowhere')?.where, 'line 4');
  assert.equal(has('script', 'again')?.times, 3);
  assert.ok(has('script', 'late') && has('console', 'careful {"a":1}') && has('file', 'beside.png') && has('blocked', 'https://cdn.example/chart.js'), JSON.stringify(problems));
  await user.close();
});

it('a link is handed to the panel, and the page stays', async () => {
  const user = await panel();
  await user.show(`<a id=out href="${base}/away">out</a> <a id=blank target=_blank href="//site.example/x">blank</a> <a id=near href="../b/other.html#top">near</a> <a id=own href="${base}/away">own</a> <a id=down href="#end">down</a> <button id=win onclick="window.open('https://a.example/')">open</button> <form id=f onsubmit="said.textContent='sent '+q.value;return false"><input id=q value=1><button id=go>Go</button></form><form><button id=bare>Bare</button></form><p id=said></p><p style="height:2000px"></p><p id=end>End</p><script>own.onclick=(e)=>{e.preventDefault();said.textContent='own'}</script>`);
  for (const id of ['out', 'blank', 'near', 'win']) await user.press(`#${id}`);
  assert.deepEqual((await user.heard('dsh-page-open')).map(({ href }) => href), [`${base}/away`, '//site.example/x', '../b/other.html#top', 'https://a.example/']);
  await user.press('#own');
  assert.equal(await user.ask('said.textContent'), 'own', 'a page may handle its links itself');
  await user.press('#go');
  assert.equal(await user.ask('said.textContent'), 'sent 1', 'an ordinary form works');
  await user.press('#bare');
  await user.press('#down');
  assert.ok(await user.ask('scrollY') > 500, 'a link inside the page works');
  await sleep(1200);
  assert.deepEqual([(await user.heard('left')).length, await user.ask('said.textContent')], [0, 'sent 1'], 'the page is still there');
  await user.close();
});

it('a page that goes away by itself comes back once', async () => {
  const user = await panel();
  await user.start(`<p>Artifact</p><script>if(!window.name)setTimeout(()=>{location.href='${base}/away'},100)</script>`);
  await user.until('log.some((one) => one.type === "left")', 'the first time');
  await user.until('log.filter((one) => one.type === "left").length === 2', 'the second time');
  assert.deepEqual((await user.heard('left')).map(({ again }) => again), [false, true]);
  assert.equal(await user.run('box.children.length'), 0, 'then it is not shown any more');
  await user.close();
});

it('a page cannot reach the network, wherever its header stands', async () => {
  const user = await panel();
  await user.show(`<header>No head</header><img src="${base}/away"><script>fetch('${base}/away').then(()=>{document.title='reached'},()=>{document.title='refused'})</script>`);
  await user.until('Math.max(0, ...log.filter((one) => one.type === "dsh-page-problems").map((one) => one.problems.length)) >= 2', 'both refusals');
  assert.equal(await user.ask('document.title'), 'refused');
  await user.close();
});

it('an agent reads a page, hears of its errors once, and follows it to a new version', async () => {
  const user = await panel();
  await user.run('withAgent()');
  const tool = (name, args) => user.run(`tool(${JSON.stringify(name)}, ${JSON.stringify(args || {})})`);
  await user.show('<h1>One</h1><button onclick="broken()">Go</button><script>nowhere()</script>');
  assert.match((await tool('problems')).data.problems.join(), /^script: .*nowhere is not defined.*: line 1$/);
  const read = await tool('dsh_artifact_query', { selector: 'h1', fields: ['text'] });
  assert.deepEqual(read, { ok: true, data: { matches: [{ tag: 'h1', text: 'One' }], truncated: false }, error: null });
  const pressed = await tool('dsh_artifact_act', { action: { kind: 'click', selector: 'button' } });
  assert.match(pressed.data.problems?.join() || '', /broken is not defined/, 'the press that broke something says so itself');
  await user.show('<h1>Two</h1>');
  const next = await tool('dsh_artifact_query', { selector: 'h1', fields: ['text'] });
  assert.deepEqual([next.data.matches[0].text, next.data.problems], ['Two', undefined]);
  await user.close();
});

it('ticks and numbers stay with their row, and a label may change', async () => {
  const user = await panel();
  const page = (rows, label, start) => `<ul>${rows.map((row) => `<li><input type=checkbox> ${row}</li>`).join('')}</ul><label>${label} <input id=budget></label><label>Speed <b>${start}</b> <input type=range oninput="this.previousElementSibling.textContent=this.value"></label><label><input type=radio name=size value=l onchange="said.textContent='l'"> Large</label><label><input type=radio name=size value=s onchange="said.textContent='s'"> Small</label><p id=said></p>`;
  await user.show(page(['Pay rent', 'Call Eva'], 'Budget', 50));
  await user.press('li input'); await user.press('#budget'); await user.type('1500'); await user.press('[value=l]'); await user.press('[value=s]'); await user.press('[type=range]');
  const speed = await user.ask('document.querySelector("[type=range]").value');
  await sleep(1600);
  await user.show(page(['Send the contract', 'Pay rent', 'Call Eva'], 'Budget, USD', 50));
  assert.deepEqual(await user.ask('[[...document.querySelectorAll("li input")].map((one) => one.checked), budget.value, document.querySelector("[type=range]").value, document.querySelector(":checked[type=radio]").value, said.textContent]'),
    [[false, true, false], '1500', speed, 's', 's']);
  await user.close();
});

it('nothing typed is lost: while the next version loads, and when one in between has no field', async () => {
  const user = await panel();
  const slow = '<script>for (const end = performance.now() + 500; performance.now() < end;);</script>';
  await user.show('<textarea id=t></textarea><div id=note contenteditable>Notes</div>one');
  await user.press('#note'); await user.type('my '); await user.press('#t'); await user.type('Hello'); await sleep(1600);
  const two = await user.start(`<textarea id=t></textarea><div id=note contenteditable>Notes</div>two${slow}`);
  for (const letter of ' world') { await sleep(70); await user.type(letter); }
  await user.there(two);
  assert.deepEqual(await user.ask('[document.body.innerText.includes("two"), t.value, note.textContent.replace(/my\\s/, "")]'), [true, 'Hello world', 'Notes']);
  await sleep(1600);
  await user.show('nothing yet');
  await user.show('<textarea id=t></textarea><div id=note contenteditable>Notes</div>four');
  assert.deepEqual(await user.ask('[t.value, /my\\s/.test(note.textContent)]'), ['Hello world', true]);
  await user.close();
});

it('titles that float or are hidden do not hold the place, and a view of the page stays', async () => {
  const user = await panel();
  const page = (n) => `<header style="position:sticky;top:0"><h1>Report</h1></header><div style="height:3000px">${n}</div><dialog><h3>Closed</h3></dialog><p id=view></p><script>const route=()=>{view.textContent=location.hash};onhashchange=route;route()</script>`;
  await user.show(page(1));
  await user.ask('location.hash = "#/orders"; scrollTo(0, 2000)');
  await user.show(page(2));
  assert.deepEqual(await user.ask('[scrollY, view.textContent, document.querySelector("div").textContent]'), [2000, '#/orders', '2']);
  await user.close();
});

it('a page makes up no press, and speaks in nobody else\'s name', async () => {
  const user = await panel();
  await user.show('<a id=a href="https://a.example/">a</a><button id=b>b</button><script>parent.postMessage({ type: "dsh-page-press" }, "*"); parent.postMessage({ type: "dsh-page-open", href: "https://b.example/" }, "*"); b.click(); b.dispatchEvent(new MouseEvent("click", { bubbles: true })); const { postMessage } = MessagePort.prototype; MessagePort.prototype.postMessage = function (...all) { window.stolen = this; return postMessage.apply(this, all); };</script>');
  await sleep(300);
  assert.deepEqual([(await user.heard('dsh-page-press')).length, (await user.heard('dsh-page-open')).length], [0, 0]);
  await user.press('#b');
  assert.equal((await user.heard('dsh-page-press')).filter(({ again }) => !again).length, 1);
  assert.equal(await user.ask('typeof window.stolen'), 'undefined');
  await user.close();
});

it('a page that writes itself anew is still the artifact', async () => {
  const user = await panel();
  await user.show('<button id=go onclick="document.open();document.write(\'<input id=q><a id=l href=other.html>Result</a>\' + probe);document.close()">Go</button><script>const probe = [...document.scripts].find((one) => one.text.includes("e.data.probe")).outerHTML</script>');
  await user.press('#go'); await sleep(500);
  await user.press('#l');
  assert.deepEqual([(await user.heard('left')).length, (await user.heard('dsh-page-open')).map(({ href }) => href)], [0, ['other.html']]);
  await user.close();
});

it('our scripts break no script of the page, whatever stands in it', async () => {
  const user = await panel();
  await user.show('<h1>İstanbul, İzmir</h1><button id=b>b</button><script>function show(text) { return "<html><body>" + text + "</body></html>"; }\nb.onclick = () => { b.textContent = show(1).length; };</script>');
  await user.press('#b');
  assert.deepEqual(await user.ask('[b.textContent, document.body.innerText.trim().split("\\n")[0]]'), ['27', 'İstanbul, İzmir']);
  await user.close();
});

it('answers find their question when the agent numbers them anew, and in a list drawn anew', async () => {
  const user = await panel();
  const survey = (questions) => questions.map((text, i) => `<div><h3>${text}</h3><label><input type=radio name=q${i + 1} value=yes> yes</label><label><input type=radio name=q${i + 1} value=no> no</label></div>`).join('');
  const list = (things) => `<ul id=list></ul><script>const things = ${JSON.stringify(things)}.map((name) => ({ name })); const draw = () => { list.innerHTML = things.map((one, i) => \`<li><input type=checkbox id=t\${i} \${one.done ? 'checked' : ''} onchange="things[\${i}].done=this.checked;draw()"><label for=t\${i}>\${one.name}</label></li>\`).join(''); }; draw();</script>`;
  const answers = `Object.fromEntries([...document.querySelectorAll('h3')].map((h) => [h.textContent, h.parentElement.querySelector(':checked')?.value || '-']).concat([...document.querySelectorAll('#list li')].map((li) => [li.textContent, li.firstChild.checked])))`;
  await user.show(survey(['Do you take the car?', 'Do you need a hotel?']) + list(['Passport', 'Charger', 'Map']));
  await user.press('[name=q1]'); await user.press('[name=q2][value=no]'); await user.press('#t0'); await user.press('#t2');
  await sleep(1600);
  await user.show(survey(['Do you smoke?', 'Do you take the car?', 'Do you need a hotel?']) + list(['Tickets', 'Passport', 'Charger', 'Map']));
  assert.deepEqual(await user.ask(answers), { 'Do you smoke?': '-', 'Do you take the car?': 'yes', 'Do you need a hotel?': 'no', Tickets: false, Passport: true, Charger: false, Map: true });
  await user.close();
});

it('a page that leads elsewhere by a script keeps the words, and a link opens though the page stops the press', async () => {
  const user = await panel();
  await user.show(`<textarea id=t></textarea><div onclick="event.stopPropagation()"><a id=a href="https://a.example/">a</a></div><button id=go onclick="location.href='${base}/away'">go</button>`);
  await user.press('#t'); await user.type('my words'); await user.press('#a');
  assert.deepEqual((await user.heard('dsh-page-open')).map(({ href }) => href), ['https://a.example/']);
  for (const times of [1, 2]) { await user.press('#go'); await user.until(`log.filter((one) => one.type === 'left').length >= ${times}`, 'the page to leave'); await user.soon('t.value', 'my words'); }
  await user.close();
});

it('what the user answered is not asked again, a log stays at its end, and two hands on one text are told', async () => {
  const user = await panel();
  const page = (n, text) => `<textarea id=t>${text}</textarea><input type=checkbox id=gift onchange="if (confirm('Really?')) dlg.showModal()"><dialog id=dlg><button id=close onclick="dlg.close()">Close</button></dialog><div id=log style="height:100px;overflow:auto">${Array.from({ length: 30 * n }, (_, i) => `<p>${i}</p>`).join('')}</div>`;
  await user.show(page(1, 'Dear sir'));
  await user.ask('confirm = () => true; log.scrollTop = 1e6');
  await user.press('#t'); await user.type('!'); await user.press('#gift'); await user.press('#close'); await sleep(1600);
  await user.show(page(2, 'Dear madam'));
  assert.deepEqual(await user.ask('[gift.checked, dlg.open, log.scrollHeight - log.clientHeight - log.scrollTop < 4, t.value.includes("Dear sir".slice(0, 4)) && t.value.includes("!")]'), [true, false, true, true]);
  assert.equal((await user.heard('mixed')).length, 1);
  await user.close();
});

it('a press with the keys is one too, a tick of a script is none, and a hidden panel draws again', async () => {
  const user = await panel();
  await user.run('withAgent()');
  const page = (n) => `<textarea id=t></textarea><input type=checkbox id=c><p id=w></p><b>${n}</b><script>w.textContent = innerWidth</script>`;
  await user.show(page(1));
  await user.run("tool('dsh_artifact_act', { action: { kind: 'click', selector: '#c' } })");
  const presses = async () => (await user.heard('dsh-page-press')).filter(({ again, agent }) => !again && !agent).length;
  assert.equal(await presses(), 0);
  await user.press('#t'); await user.key('Enter', 13, 2);
  assert.equal(await presses(), 2);
  await sleep(1600);
  await user.run('box.style.display = "none"');
  await user.show(page(2));
  await user.run('box.style.display = ""');
  await user.soon('[document.querySelector("b").textContent, w.textContent]', ['2', '600']);
  await user.close();
});

let failed = 0;
await Promise.all(cases.map(async ({ name, run }) => {
  const at = Date.now();
  try { await run(); console.log(`ok   ${name} (${Date.now() - at} ms)`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 14).join('\n     ')}`); }
}));
server.closeAllConnections(); server.close();
await chrome.close();
console.log(`\n${cases.length - failed} of ${cases.length} passed in ${chrome.version}`);
process.exit(failed ? 1 : 0);
