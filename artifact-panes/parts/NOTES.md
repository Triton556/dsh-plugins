# The page in the panel, and what waits at the message box

```
page.js ── reads the file, follows its changes ── seat.js ── a frame without rights ── keeper.js inside it
   │                                                  └─ the next version loads behind the shown one
   └─ answers, errors, links ── ../client.js ── items at the message box ── outbox.js ── DSH sends
```

| Part | Gets | Gives |
| --- | --- | --- |
| `page.js` | `read(signal)`, the path, `addressOf(path)` | the page on the screen; `control.current` with `reload()` and `show(bytes)`; `onFrame(frame)` for the tools of the agent |
| `seat.js` | an address and what to keep: `all`, `place`, `nothing` | the frame that is the page now |
| `keeper.js` | a script tag before everything of the page | through a port of its own: loads, presses, problems, links; answers to save and restore |
| `fields.js` | the page, with keeper.js | what the user put in, and the same fields in the next version |
| `press.js` | the presses that keeper.js reports | may this open something, may this be an answer |
| `files.js` | the remote function of DSH, the folder of a chat | the bytes of a file, the address of its tab, its short name |
| `outbox.js` | the draft of DSH, what waits, the press of the user | the block in the message; which items went out |

These files are the source. `node tools/build.mjs` writes them into `client.js`.

What must stay true:

- **Only `files.js` knows how DSH names files.** Up to 0.3 a path may be relative to the folder of the
  chat; since 0.4 it is whole and stands in an object. It tries the new rule once and keeps what the
  first answer tells. Outside of it a page of the chat is always `artifacts/…`: the list, the answers
  and the agent compare these names. A tab has the address DSH itself would give it, or the same page
  stands there twice.

- **The policy and all our scripts are the very first thing in the page** (`withCsp`), before its own
  doctype and comments. Every search for "the right place" was wrong once: `<header>` was taken for
  `<head>`, `<!-->` ends a comment for Chrome, `</body>` stood in a string of a script. The same
  policy stands at the frame (`csp`), where it also keeps foreign sites out.
- **The panel decides, the page only tells**, and what matters is told where no script of the page
  can speak: keeper.js runs first and sends a port to the panel; the first greeting counts. It
  takes `postMessage` and the reading of messages before the page could replace them. Messages of
  the page itself (`hear`) are requests, never facts.
- **Only the user opens and answers.** A press in this very page, seen by the browser as a real one,
  stands for one opening and one answer to each question, for two minutes: people read "Really
  send?" first. With the mouse, a finger or the keys. The focus or a press elsewhere in DSH is not
  enough: the page could wait until the user types in the chat. When the tools of the agent press,
  there is no press of the user any more.
- **What is not taken is said**: to the page (`ok: false`) and to the user. A page that shows "sent"
  while nothing was stored is the worst of all.
- **A page never leaves its frame.** The foreign site would stand there under the name of the
  artifact. The keeper catches links and `window.open`. What it cannot catch, such as
  `location.href`, shows itself: every load of the artifact is told through the port, and a load
  that is not is a foreign one. The artifact comes back once, or the two would go on for ever.
- **Forms are allowed, sending them is not**: `allow-forms` in the sandbox, because without it a
  page hears nothing of its own button, and `form-action 'none'` in the policy.
- **A new version keeps what the user did, not what the page did**: only fields the user typed in,
  only sections they opened. Values set by scripts belong to the version that set them.
  Passwords and files are never kept.
- **A value goes to the same field or nowhere** (`finder`). A field is its id or name together with
  the words around it, as they were before the user touched it, without numbers. Agents number
  their fields anew when they put one in between, so the words count for more than the id.
  Equal ones are told apart by their order only while there are as many of them as before.
- **The element itself says nothing**: many pages draw their list anew after every tick.
- **What the user answered is not asked again**: while values are put back, `confirm` and the dialogs
  of the page are silent.
- **When both changed one text, the user's stands there and they are told.** Reload shows the other.
- **What has no place in this version waits for the next one** (`missing`). Agents write a page in
  steps, and one in between may have no form.
- **The page hears of a restored value as of a typed one**, and only when it differs: a press for
  ticks, the setter of the browser for text. Frameworks overlook anything else.
- **The place is held by the heading**, not by a number of pixels: the text above it may have
  grown. Not by one that floats or is hidden. Who stands at the end stays at the end.
- **A page never runs without its width**, or its charts stay empty. The frame is drawn before
  anything is loaded into it; else one page in four began at zero on a busy computer. A page that
  was loaded while its panel was hidden is loaded once more when it can be seen.
- **A new version waits while the user types**, at most twenty seconds, and takes over what they
  did while it was loading.
- **The focus comes after the swap.** Nothing in a hidden frame can take it.
- **Reload starts the page anew**: it keeps the place, not the fields. It is the way out of a page
  that is stuck.
- **Nothing is searched through for every frame or every field**: a table with twenty thousand cells
  is swapped in under a second. `labels` of the browser walks the whole page each time.
- **Nothing that waits gets lost, and no word of the user.** `outbox.js` goes by what DSH did
  with the draft: emptied means sent, still there means refused. It takes no press while another
  message is on its way, and none for a command: `/plan off` with a block after it switched the
  plan mode on.
- **The draft goes back as the object it was read as**, with its quotes and references.
- **Sent is what DSH was seen sending.** A draft that changed without that was changed by the user.
  And only what went out leaves the list: an annotation that was edited meanwhile is another one.
- **One press, one message.** From the press until DSH has taken the message (`stage`) the box
  belongs to it: the button was grey, writing the block switches it on, and Chrome sends the click
  of the same press after that. Let through, it sent, and our own press then hit "Stop". What the
  user types in this time would go out half written, so it is held back as well.
- **The block never stays in the draft.** DSH keeps drafts on the disk, so `tidy` takes one out that
  comes back after a restart, and `strip` finds also what is left of a block.
- **One outbox for a chat**, not for a message box: DSH draws the box anew when the user comes back
  to the chat, and a message may be on its way meanwhile.

Known and left:

- The policy keeps a page from the network by mistake and from every answer of it. It does not stop
  a page that is out to tell something: a change of the address (seen by the user, the artifact
  comes back), WebRTC, `prerender` and `preconnect` get through in Chrome 159.
- In a chat that has not begun, DSH moves the words when the user picks another workspace. What
  waits beside them stays in the old one.

How to check:

```sh
node --test artifact-panes/test/*.test.mjs   # outbox: every way to lose something; press: whose press
node artifact-panes/test/page-chrome.mjs     # pages in a private real Chrome, about 10 seconds
```

By eye: an artifact with a form, in DSH with and without the theme Claude Style, light and dark.
