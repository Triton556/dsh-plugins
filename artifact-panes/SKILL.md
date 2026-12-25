---
name: artifact-panes
description: "Show the user an HTML page beside the chat: a report, a dashboard, a comparison, a plan, a form with choices. Write it to artifacts/, open it in the right panel, look at it, change it, and read what the user answered."
---

# Artifacts beside the chat

An artifact is one HTML file under `artifacts/` in the working folder. The right panel shows it
next to the chat. The page runs its own scripts, but it has no network, sees no files beside it
and has no `localStorage`. So put styles, scripts, data and pictures (as `data:`) into the file.
Up to 5 MB.

## The usual route

1. Write `artifacts/<project>/<topic>.html`.
2. `dsh_artifact_open {"path": "artifacts/<project>/<topic>.html"}` shows it.
3. Look at it: `dsh_artifact_query` reads texts, sizes and styles; on Windows
   `computer_shot {"window": "DeepSeek Harness", "method": "print"}` shows the picture. Fix what
   looks wrong.
4. Read `problems` in the answers: errors of the page's scripts with their line, files and
   addresses that did not load. Each is told once. The user sees them above the page.
5. Change the file; the panel shows the new version within seconds. The user keeps their place
   and what they typed, as long as headings and fields keep their names.

Reuse one file for one topic: the user keeps the tab, and the link in the chat stays right.

## What the answers mean

| Answer | Meaning |
| --- | --- |
| `opened: true, ready: true` | It is on screen; `context` has the `tabId` and `documentId` for the next calls |
| `ready: false` | The tab is there and still loads; `notDone` names what to ask for again with `dsh_artifact_navigate` |
| `focused: false` | You asked for `focus: true`, but the user is busy elsewhere; the artifact is open anyway |
| `queued: true` | This chat is not on screen; the tab opens if the user returns within ten minutes. Give the file as a link too |
| `SESSION_NOT_VISIBLE` | Reading or using the page needs the chat on screen; the file can still be changed |
| `UNKNOWN_EFFECT` | It may have worked; look at `dsh_artifact_tabs` before you repeat it |

`dsh_artifact_tabs` lists open tabs, waiting requests, and under `recent` what became of requests
that waited.

## Inside the page

- `dsh_artifact_query` reads parts of the page, `dsh_artifact_wait` waits for an element or a text.
- `dsh_artifact_act` clicks, types and selects. `dsh_artifact_navigate` scrolls or jumps to `#section`.
- Take `target` from the latest answer: after a reload the document is a new one.
- `dsh_artifact_list` finds artifacts of this folder, `dsh_artifact_close` closes a tab.
- `dsh_ui_panel_tabs` lists the other tabs of the panel.
- A link to a site opens in the user's browser, a link to a file (`other.html`) in a new tab of the
  panel, `#section` scrolls. Forms work with `onsubmit`; nothing is sent anywhere. "Copy" with
  `navigator.clipboard.writeText` works. Downloads and `location.reload()` do nothing: write a file
  for the user yourself, and restart the page with a function of its own.

## When the user has to choose

Put the options, a comment field and a send button into the page. It talks to the panel with messages;
`requestId` is a name for this question that no other page uses, such as project and date:

```js
const id = 'trip-2026-05-route';
const tell = (type, answers) => parent.postMessage({ type, requestId: id, answers }, '*');
tell('dsh-artifact-ready');                    // on load: ask for what was chosen before
tell('dsh-artifact-draft', answers);           // on every change: survives a reload
tell('dsh-artifact-answer', answers);          // on the button: the final answer
addEventListener('message', ({ data }) => {
  if (data.requestId === id && data.type === 'dsh-artifact-restore') show(data.answers);
  if (data.type === 'dsh-artifact-ack' && data.kind === 'final' && data.ok) showSent();
});
```

The answer comes with the user's next message, as an item with `kind: "answer"`; it also lies in
`.dsh/artifact-panes/answers/<time>-<requestId>.json`. `drafts/` holds unfinished
choices, not decisions. Only a press of the user counts. When you press the button
yourself to try the page, the acknowledgement has `ok: false, test: true` and nothing is stored: that
is right. Show "sent" only after the acknowledgement.
