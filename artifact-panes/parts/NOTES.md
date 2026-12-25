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
| `keeper.js` | a script tag before everything of the page | messages: here, problems, open a link; answers to save and restore |
| `outbox.js` | the draft of DSH, what waits, the press of the user | the block in the message; which items went out |

These files are the source. `node tools/build.mjs` writes them into `client.js`.

What must stay true:

- **The policy and the keeper stand before everything of the page but the doctype.** "After
  `<head>`" also found `<header>`; then the policy stood in the body, Chrome ignored it, and the
  page had the network.
- **The panel decides, the page only tells.** Every message can be made up by a script of the
  page. So a link opens and an answer counts only after a press of the user: an agent that tries
  its own page presses the same buttons, and that is no decision of the user.
- **A page never leaves its frame.** The foreign site would stand there under the name of the
  artifact. The keeper catches links and `window.open`. What it cannot catch, such as
  `location.href`, shows itself: a document that does not greet is a foreign one, and the
  artifact comes back. Once, or the two would go on for ever.
- **Forms are allowed, sending them is not**: `allow-forms` in the sandbox, because without it a
  page hears nothing of its own button, and `form-action 'none'` in the policy.
- **A new version keeps what the user did, not what the page did**: only fields the user typed in,
  only sections they opened. Values set by scripts belong to the version that set them.
  Passwords and files are never kept.
- **The place is held by the heading**, not by a number of pixels: the text above it may have grown.
- **A new version waits while the user types**, at most twenty seconds.
- **The focus comes after the swap.** Nothing in a hidden frame can take it.
- **Reload starts the page anew**: it keeps the place, not the fields. It is the way out of a page
  that is stuck.
- **Nothing that waits gets lost, and no word of the user.** `outbox.js` goes by what DSH did
  with the draft: emptied means sent, still there means refused. It takes no press while another
  message is on its way, and none for a command: `/plan off` with a block after it switched the
  plan mode on.
- **The draft goes back as the object it was read as**, with its quotes and references.
- **One outbox for a chat**, not for a message box: DSH draws the box anew when the user comes back
  to the chat, and a message may be on its way meanwhile.

How to check:

```sh
node --test artifact-panes/test/*.test.mjs   # outbox.test.mjs: every way to lose something
node artifact-panes/test/page-chrome.mjs     # pages in a private real Chrome, about 10 seconds
```

By eye: an artifact with a form, in DSH with and without the theme Claude Style, light and dark.
