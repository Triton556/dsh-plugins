---
name: artifact-panes
description: "Show the user an HTML page beside the chat: a report, a dashboard, a comparison, a plan, a form with choices. Write it to artifacts/, open it in the right panel, look at it, change it, and read what the user answered."
---

# Artifacts beside the chat

An artifact is one HTML file under `artifacts/` in the working folder. The right panel shows it
next to the chat. The page runs its own scripts but is cut off from DSH and from the network
rights of the app, so put everything it needs into the file.

## The usual route

1. Write `artifacts/<project>/<topic>.html`.
2. `dsh_artifact_open {"path": "artifacts/<project>/<topic>.html"}` shows it.
3. `dsh_artifact_screenshot` shows you what the user sees. Fix what looks wrong.
4. Change the file; the panel notices and reloads by itself.

Reuse one file for one topic: the user keeps the tab, and the link in the chat stays right.

## What the answers mean

| Answer | Meaning |
| --- | --- |
| `opened: true, ready: true` | It is on screen; `context` has the `tabId` and `documentId` for the next calls |
| `ready: false` | The tab is there and still loads; ask `dsh_artifact_tabs` in a moment |
| `focused: false` | The user is busy elsewhere and keeps the focus; the artifact is open anyway |
| `queued: true` | This chat is not on screen; the tab opens when the user returns to it |
| `SESSION_NOT_VISIBLE` | Reading or using the page needs the chat on screen; the file can still be changed |
| `UNKNOWN_EFFECT` | It may have worked; look at `dsh_artifact_tabs` before you repeat it |

`dsh_artifact_tabs` lists open tabs, waiting requests, and under `recent` what became of requests
that waited.

## Inside the page

- `dsh_artifact_query` reads parts of the page, `dsh_artifact_wait` waits for an element or a text.
- `dsh_artifact_act` clicks, types and selects. `dsh_artifact_navigate` scrolls or jumps to `#section`.
- Take `target` from the latest answer: after a reload the document is a new one.
- `dsh_artifact_list` finds artifacts of this folder, `dsh_artifact_close` closes a tab.
- `dsh_ui_panel_tabs` and `dsh_ui_panel_open` work with the other tabs of the panel.

## When the user has to choose

Put the options, a comment field and a send button into the page. It talks to the panel with messages;
`requestId` is a name you choose for this question:

```js
const id = 'route-choice';
const tell = (type, answers) => parent.postMessage({ type, requestId: id, answers }, '*');
tell('dsh-artifact-ready');                    // on load: ask for what was chosen before
tell('dsh-artifact-draft', answers);           // on every change: survives a reload
tell('dsh-artifact-answer', answers);          // on the button: the final answer
addEventListener('message', ({ data }) => {
  if (data.requestId === id && data.type === 'dsh-artifact-restore') show(data.answers);
  if (data.type === 'dsh-artifact-ack' && data.kind === 'final' && data.ok) showSent();
});
```

The final answer is a new file `.dsh/artifact-panes/answers/<time>-<requestId>.json` in the working
folder. `drafts/<requestId>.json` beside it is an unfinished choice, not a decision. Show "sent" only
after the acknowledgement.
