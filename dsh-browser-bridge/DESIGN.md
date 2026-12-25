# How the browser bridge works

```
agent ── browser_run ───── broker ── pipe or socket ── native host ── extension ── tab
        plugin/index.js  broker.mjs     pipe.mjs     native-host.mjs  extension/   chrome.debugger
        plugin/program/
        plugin/tools.mjs
```

An agent has one tool, `browser_run`, that takes a short program
([plugin/program/NOTES.md](plugin/program/NOTES.md)). When the user turns the switch **Separate
browser tools** it gets nineteen tools instead, one for every kind of step (`plugin/tools.mjs` and
`plugin/SKILL.md`). It never gets both: side by side they only make it choose, and it chose badly.
Both ways end in the same requests to the extension. Trials with real
agents decided for the program: on pages that change during the work it was as reliable, with
half the steps and a quarter of the tokens.

The extension attaches Chrome's debugger from inside the running browser. No debugging port
is opened and Chrome is never restarted, so tabs and sign-ins survive.

## Parts

| Part | Job |
| --- | --- |
| `plugin/program/` | `browser_run`: the sandbox, the functions of a program, help and hints |
| `plugin/tools.mjs` | The separate tools: names, descriptions, parameters, and the text of every answer |
| `plugin/tool-set.mjs`, `separate-tools.mjs` | Which of the two sets agents have, and the switch for it: an entry of the plugin that DSH shows, off by default. `tools: separate` in the profile sets where it begins |
| `plugin/index.js` | Connects the tools, the skill and the status route to DSH; adds who is calling; checks upload paths |
| `plugin/broker.mjs` | One connection per DSH process, many requests in flight, version check, deadlines, and patience while Chrome starts the extension again |
| `plugin/pipe.mjs` | The address. The host imports it too, so both sides always agree |
| `plugin/files.mjs` | Files between a page and the working folder: which may go out, where one may be put, a download folder the system keeps shut |
| `plugin/comments.mjs` | Hands each comment of the user to one window of DSH |
| `host/native-host.mjs` | Passes requests between DSH and the extension, and tells the extension whether DSH reaches it; no knowledge of pages |
| `extension/src/host-link.js` | Messages in and out of the extension |
| `extension/background.js` | What wakes the service worker, and who listens to Chrome |
| `extension/src/commands.js` | What each request does; order within a tab; honest outcomes |
| `extension/src/owners.js` | Who controls which tab; groups and badges |
| `extension/src/policy.js` | Sites the user closed or made read-only, for pages, frames and redirects |
| `extension/src/new-tabs.js` | Tabs and windows a page opens; gives the user their place back; whether something in a tab is the agent's doing |
| `extension/src/debugger.js` | Debugger sessions, dialogs, frames, focus emulation |
| `extension/src/snapshot.js` | The outline with references |
| `extension/src/settle.js` | Waits until a page has shown what a step brought about |
| `extension/src/words.js` | When words name a text and when only a part of another one |
| `extension/src/targets.js` | Finds an element by role, name and row at the moment of a step |
| `extension/src/clipboard.js` | The clipboard of an agent, apart from the one of the user; the hold on the functions of a page |
| `extension/src/abilities/` | Downloads, dragging, messages and requests, phone view, PDF; one file each ([NOTES.md](extension/src/abilities/NOTES.md)) |
| `extension/src/same.js` | Whether a row or card is still the one the agent saw |
| `extension/src/requests.js` | Whether a sent form brought the page; survives a new session |
| `extension/src/input.js`, `fields.js`, `page.js` | Mouse and keys, form fields, reading and navigation |
| `extension/src/in-page.js` | Functions that run inside the page |
| `extension/src/comments/` | Comments of the user on a page, on their way to the message box ([NOTES.md](extension/src/comments/NOTES.md)) |
| `setup.mjs` | Generated files, registration in Chrome, checks |

## What must stay true

1. **"Nothing was sent" is only said when it is so.** `sending()` is called right before the
   first input event. A failure before it is a refusal, a failure after it is `UNCERTAIN`.
   Otherwise an agent repeats an order that already went through.
2. **An agent never activates a tab or a window.** The user works in the same Chrome. Chrome
   itself brings new tabs and tabs with dialogs to the front; `new-tabs.js` gives the user
   their place back.
3. **Requests to one tab run in the order they came, different tabs run side by side.**
   Waiting does not take a place in the queue: another agent may wait for what this one does.
4. **A tab has at most one controlling agent.** The broker adds the DSH session id; tools have
   no parameter for it, so an agent cannot act as another one.
5. **The address decides which host serves.** The system gives a pipe or socket to one process
   and frees it when that process dies. A lock file would need guesses about dead processes.
6. **Both sides check the protocol version first.** After an update DSH, the host and the
   extension restart at different times; old and new parts must not act on a page together.
   Raise `PROTOCOL_VERSION` in `broker.mjs` and `commands.js` when a message changes meaning.
7. **An element is recognised, not guessed.** Lists reuse their nodes: when an invoice is
   paid, the same Pay button stands beside the next one. Rules that infer from the texts which
   change is harmless (running clocks, "most words are the same", a unique rest) were written
   and tested here, and every one of them pressed a wrong button in some ordinary page. So any
   change is shown to the agent with a new reference. Two questions are kept apart:
   - *Is this still the same place?* (`placeOf`) For one of several "Buy" the largest block
     without a second one is compared, for a button that exists once the nearest block with a
     text and the heading above it. A block that says nothing beyond buttons does not count, nor one that says the same
     as its neighbour ("Reply Delete"); a title that is a link does. The form, footer or
     toolbar of a card is no border, a menu bar is. Long blocks count to their end. Too large
     costs a question, too small presses the wrong button, so large it is.
   - *Which card do the agent's words name?* (`row`, `belongs`) Here the card beside it must
     not count. The words must stand there as they did before, fit no other control of the
     kind, and the button itself must still say the same. A line counts as a person reads it,
     also when it consists of many text nodes ("Order #", "1002").
   While one call fills a form, its own card may show hints and sums, as long as its title and
   all untouched cards stay as they were. Compare only texts from the same source: `innerText`
   and the drawn text differ on a page that did not change. When a busy page cannot be
   compared, the answer is a refusal, not a click. Reading, scrolling and pictures send nothing
   and need no comparison.
8. **Numbers never repeat.** Snapshots, requests to the extension and Chrome profiles have ids
   that survive or differ after a restart of any part, and only `nextNumber()` hands out
   snapshot numbers. Otherwise an old reference or a late answer meets something new.
9. **Site rules hold for everything the user sees as that site**: every frame, the address a
   redirect or the history ends at, other spellings of the name, and titles in lists.
   Keys follow the focus, so the frame that holds it is checked again before every key and
   every letter as soon as there is more than one; a closed frame is in no list of frames and
   has to be looked for.
   A setting that protects fails loudly when it cannot be read.
10. **Page text is quoted or framed.** The frame around it has a new number every time, so a
    page cannot continue in the voice of the tool.
11. **The log never holds page content.** People send logs to others.
12. **Another Chrome profile is agreed on agent by agent.** Each profile has its own sign-ins.
    One agent that asked the user must not move the others, which know nothing of it. The
    notice carries a code, so nobody agrees in the same breath in which they learn of it.
13. **A click presses what the agent named, or nothing.** A point counts only when the element
    itself takes the click there. A part inside takes its place only when it fills the whole
    element and nothing lies over it. An entry of a menu, a tree or a row of tabs whose
    middle is taken by a button or another entry is pressed on its name, as a person does it.
    After the mouse has arrived everything is compared once more, since pages react to it. A button that
    the page draws anew under the mouse must have the same role, name and surroundings.
14. **What nobody saw is not known.** How a page came is noted only from the request itself.
    An assumption ("the agent gave the address, so it was a GET") sent an order twice.
15. **A refusal must have a way on.** A check that never passes is as bad as none: the agent
    can neither act nor leave. Each one names the next step, and the tests take that step.
16. **The clipboard of the computer belongs to the user.** Keys for copy and paste are carried
    out as page events, and as long as the bridge gives a page the focus, the clipboard
    functions of the page lead to a clipboard of the agent. A real `MOD+C` would replace what
    the user copied a minute ago, and a "Paste" button would hand it to a page. These
    functions allow a page no more than Chrome does, and the page finds nothing in them to
    read or to switch off. HTML goes into another page only as formatting.
17. **An element named by words must be the only one that fits.** What a whole word is stands in
    one place (`words.js`) for the extension, the page and the programs: "B-3" is not "B-30",
    "example.com" not "shop.example.com", "Room 2" not "Room 5" beside "2 beds". Words that
    once were a whole cell or name keep meaning exactly that: when "Anna Berg" is gone,
    "Anna Berg-Lind" does not take the place.
18. **An answer comes when the page is done with the step.** The requests that began with a step
    are waited for, at most two seconds, and older ones never. In sixteen logs agents lost some
    twenty steps on "Saving…" and on old numbers under a new filter. A step that says what it
    expects waits for that instead, so loops stay quick.
19. **What is drawn anew is no news.** Many pages build a whole list again after every step. For
    programs an element counts as changed only when no equal one went away; the separate tools
    still get it, since they need the new references.
20. **An agent does not notice that Chrome stopped the extension.** Chrome may do so at any moment,
    and an alarm every second brings it back. The host tells its clients when it ends. The broker
    waits up to ten seconds for the next one, asks a reading again (only what its caller marks with
    `acting: false`), and sends an action once more only when it certainly never left. An action
    that was under way stays `UNCERTAIN`: nobody knows how far it came. When the user has closed
    Chrome, one call waits these ten seconds and the next ones do not, until somebody has answered. A new worker first ends the
    debugger sessions and the film page that the stopped one left. A page that asks something is left
    attached: only the session that saw the question can answer it, so the question is noted in
    `chrome.storage.session` and the new worker takes that session over until it is answered.
    Why Chrome stops it is told by the log of the host: `"event":"extension","fresh":true` means
    that the worker was stopped, `false` that only the connection had ended, for the reason in
    `ended`. A port to a native host keeps a worker alive, on Windows for hours. On one Mac with the
    same Chrome 159 it ended about every 35 s, also in the middle of calls; the cause is not known.

## Facts about Chrome behind the code

Measured in Chrome 159, hidden and visible windows, December 2026.

| Fact | Where it matters |
| --- | --- |
| Clicks and keys do not reach a background tab of a visible window. With `Emulation.setFocusEmulationEnabled` they do, also in a minimised or covered window, and the page counts as visible: animation frames and lazy loading run | `emulateFocus` |
| Switching the emulation off sends `blur`, which closes open menus | It stays on while the debugger is attached |
| Screenshots and mouse moves are answered with the next drawn frame; a still page may draw none, and a background tab draws one per second. A small screencast during the wait makes it draw at full speed: a click took 1017 ms before and 281 ms after (hidden Chrome) | `draw.js` |
| `chrome.downloads` does not know the tab; `Page.downloadWillBegin` arrives in the session of the tab within a millisecond of the entry | `abilities/downloads.js` |
| With `Input.setInterceptDrags` the browser's own drag stays inside the page | `abilities/drag.js` |
| `Runtime.enable` and `Log.enable` repeat the messages of the present page | `abilities/log.js` |
| Phone view ends with the debugger session | `tab.keep` |
| With the emulated focus a site that has the permission for the clipboard reads and writes it from a background tab, without a click | `beforeFocus`, `clipboard.js` |
| A click counts for five seconds, for its frame, the pages around it and other frames of the same origin | `carry` in `clipboard.js` |
| `Page.addScriptToEvaluateOnNewDocument` works only while the `Page` domain is on in that session. Then it also runs in a frame that a page makes and uses in the same moment | `holdClipboard` |
| `Runtime.addBinding` reaches new documents only while `Runtime` is on, which sends every console message along. So a page talks to the extension by events and a script in the world of the extension | `clipboard.js` |
| `document.open()` takes the listeners of a window away in every world | `hold`, `watchFrames` |
| Trusted Types also hold in the world that the debugger makes: there `DOMParser` and `insertHTML` throw | `put` in `clipboard.js` |
| `Page.startScreencast` fails while one runs, and a still page sends one picture after each start | `abilities/video.js` |
| `DOM.getContentQuads` counts from the viewport, `DOM.getNodeForLocation` from the top of the document | `tryPoints` |
| A command does not return while a page dialog is open | `send` ends early when a dialog opens |
| A frame from another site has its own session and coordinates; the top session cannot click into it from a background tab | `frames.js` |
| `openerTabId` is wrong for a link in a background tab; `webNavigation.onCreatedNavigationTarget` is right | `new-tabs.js` |
| A click on a file button opens the system dialog on the user's screen, up to five seconds later | It is held back in the agent's tabs always, in a lent tab around each action |
| `Page.reload` sends a form again without asking. The history says that a form led to a page, not whether it was sent by POST; only `Network.requestWillBeSent` knows, redirects included | `requests.js` |
| Until a document is painted for the first time, Chrome drops keys and clicks for it and answers that they were delivered. Seen in 1 of 90 fresh tabs of a visible window | `readyForInput` |
| The arriving mouse closes a menu it leaves, and the page below moves before the press | `clickTarget` looks again after the move |
| `checkVisibility()` is false for elements with `display: contents`, slots among them; `innerText` of something that is not drawn is its whole source text | `readText`, `matches` |
| A line break inserted alone into an editor made of `<p>` moves the caret back; inside a longer text it makes a paragraph | `typeText` |
| `chrome.debugger` drops `null` from parameters, so a page function gets `undefined` | `callOnObject` |
| "Node is detached from document" is about an element, other messages with "detached" about the session | `fromChrome` |
| Chrome still resolves an element that the page has thrown away | `isThere` in `resolveRef` |
| Chrome turns an unpacked extension off when it reloads and developer mode is off | `developerMode` in the tests |
| Lists that load while scrolling notice their end only when it comes into view in a drawn frame | `scrollToEnd` |
| A service worker that Chrome has stopped starts only through an event, and the native host ends with it. An alarm comes every second if the extension was loaded as a folder, and every 30 s at most if it was packed | `background.js` |
| A hidden page (`chrome.offscreen`) that is open when the process of the extension crashes takes the whole extension down until somebody reloads it. Without one an alarm starts it again: 3 s in a test | So the page is there only while a film is made, and nothing else may rest on it |
| macOS holds every call that opens a file in the download folder until the user has answered its question, and the call cannot be taken back | `plugin/files.mjs` |
| `chrome.tabs.remove` waits for the answer to "Leave site?" | `close` |
| Chrome gives an unloaded tab a new number | `tabMoved` |
| `document.execCommand` of a page writes into the field with the focus, also in a closed shadow tree. `input` comes and is trusted, `beforeinput` does not come. The undo history of the field keeps these words. With `selectAll` and `getSelection()` a page can read the field | `comments/picker.js` |
| An open modal dialog takes the rest of the page out of the accessibility tree | `write` in `comments/picker.js` has one only when it must |
| While the window hears `blur` because a frame takes the focus, `focus()` changes the active element, but the keys still go to the frame | `takeBack` in `comments/picker.js` |
| `ShadowRoot.elementFromPoint` also returns elements outside of the shadow tree | `alive` in `comments/picker.js` |
| In a fresh visible profile Chrome itself may not answer for the first seconds | Long times in a `--visible` test run |

## Checking a change

Unit tests cover everything outside Chrome. `test/e2e.mjs` and `test/program-e2e.mjs` start a private Chrome, go the
whole way through the registered dev host, and read the pages through a separate channel, so
the bridge never confirms itself. Run them hidden while working and with `--visible` before a
release: background input behaves differently in a visible window.

When the tests fail on one computer only, `CHROME_LOG=chrome.txt node test/e2e.mjs` keeps what Chrome
itself says, and `dsh-bridge-dev.log` in the temporary folder why each connection ended.

`test/agents/` runs real DSH agents on ordinary tasks. It shows whether the names,
descriptions and answers lead them to the goal, which no other test can.
