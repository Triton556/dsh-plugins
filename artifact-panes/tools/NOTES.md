# The tools of the agent: how they reach a page

```
agent ── host.js ── bridge.js ══ long poll ══ client.js ── MessagePort ── iframe.js in the page
         checks     one queue                 the chat on                 looks, presses,
         the path   for each chat             the screen                  types, waits
```

| File | Job |
| --- | --- |
| `contracts.js` | Names, descriptions, inputs, limits and the shape of every answer. Both sides use it |
| `host-load.mjs`, `host.js` | Register the tools in DSH; find out which chat asks; check the path of an artifact |
| `bridge.js` | The queue of a chat, receipts, deadlines, what waits for a chat that is not on the screen |
| `artifacts-root.js` | Where `artifacts/` really lies |
| `coordinator.js`, `client.js` | One poller for the chat on the screen; hands commands to the panel and to the page |
| `iframe.js` | A fixed set of actions inside the page. It runs no code of the model |
| `capture.js` | Pictures of a page. No DSH offers a safe source for them yet, so this tool stands in the catalog but is not registered (`WITHOUT_PROVIDER` in `host.js`). The same goes for opening other panels |
| `build.mjs` | Writes the generated files: `client-bundle.js`, `iframe-dispatcher.js`, `integration-fragments.txt`, `tool-schemas.json`, `manifest.json` and the regions in `../client.js` |

What must stay true:

- **A chat reaches only itself.** DSH says who calls. The host writes a key of its own for the chat to
  `.dsh/artifact-panes/tools-v1/`, and the panel reads it through DSH. No route hands it out.
- **The channel hears only DSH**: the address and host that DSH really listens on, and a caller
  without an origin only from this computer.
- **At most once.** The panel says "started" before it acts. When "done" does not come after that,
  the answer is `UNKNOWN_EFFECT`, and nothing is done a second time.
- **What needs the page needs the chat on the screen** (`SESSION_NOT_VISIBLE`). Opening and closing
  can wait: ten minutes, 32 per chat, the same path only once. The queue is gone after a restart of
  DSH. The path is checked when the request comes, so waiting gives no new rights.
- **The panel is alive while its poll is open**, up to 20 seconds each. Timers do not count: Chrome
  slows them down in a covered window.
- **A target belongs to one document.** After a reload the old one is refused, never guessed.
- **A press of the agent is no press of the user** (`parts/press.js`): it answers no question.
- **Nothing in a workspace may command the panel.** Commands once came through files
  (`open-request.json`, `ui-command.json`); any program that could write there could press every
  button of DSH.

Check: `node --test artifact-panes/test/*.test.mjs` (`host`, `queue`, `push`, `open-outcome`), and
`node artifact-panes/test/page-chrome.mjs` for the actions inside a page.
