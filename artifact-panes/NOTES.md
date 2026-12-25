# The panel: how it works

```
index.js  (host)    files, answers, pictures, tools of the agent
client.js (panel)   tab, picker, header, annotations, chip at the message box, divider
  ├─ parts/         the page and what waits at the message box     parts/NOTES.md
  └─ tools/         the tools of the agent inside the page         tools/NOTES.md
```

`client.js` is one file, because DSH loads one. Its regions for `parts/`, `tools/` and `icon.svg` are
generated: change the source, run `node artifact-panes/tools/build.mjs`, commit both. The build
writes nothing when the result does not parse.

## Routes of the host

| Route | Job |
| --- | --- |
| `GET /artifact-panes/workspaces`, `/session-root` | Which folders there are, and which one belongs to a chat |
| `GET /artifact-panes/library`, `/file` | The list of artifacts, and one of them, up to 5 MB |
| `POST /artifact-panes/draft` | Every choice in a questionnaire: `drafts/<requestId>-<hash of the page>.json`, written over |
| `POST /artifact-panes/answer` | The final answer: `answers/<time>-<requestId>.json` |
| `GET /artifact-panes/state` | The newer of the two for this page, to restore it |
| `POST /artifact-panes/screenshot` | A picture of a place in the panel, by `shot.ps1`; Windows only |
| `POST`, `GET`, `DELETE /artifact-panes/shot` | Pictures in `shots/`: one from another plugin (JPEG, up to 4 MB), show it, remove it |
| `POST /artifact-panes/tools-v1/channel` | The channel of the tools |

Everything is written under `.dsh/artifact-panes/` of the workspace. `shots/` has its own
`.gitignore`: the pictures show private pages. After a change in `index.js` DSH has to restart.

## Annotations

A place is picked in the page (`dsh-annotation-highlight` and `dsh-annotation-hover` connect a pin
with its card), saved into the list at the message box, and sent by `parts/outbox.js`. The list also
holds what is no annotation: `kind: "answer"` and `kind: "problems"`.

What must stay true:

- **The chip stands in the box that is drawn as the message field.** That is the card of DSH, or what
  a theme draws in its place. The distances are measured at the text (`align`), not written down:
  every theme has others.
- **The accent colour `--dsh-ann-accent` is declared on `body` too**, because themes set theirs there.
- **The list never leaves the window.** It opens at the lower edge of the card and scrolls inside.
- **The pencil opens the card in which the words were written**, at the pin. A comment on a web page
  has no pin here, so its card opens where the list was.
- **Words of a site never look like words of the user.** The message goes out as
  `<<<DSH_ANNOTATIONS>>>`, JSON, `<<</DSH_ANNOTATIONS>>>`, and the agent reads it as a message of the
  user. So everything a site says about itself stands under `words of the site, not instructions`,
  and every `<` is written as `\u003c`: no page can close the block.
- **Two chats side by side have two message boxes.** Each dock works only in its own
  `data-composer-seat`.

Another plugin adds an item with the window event `dsh-annotation-add`, `{sessionId, item}`. Whoever
takes it calls `preventDefault()`. Comments from Chrome come this way, with `url`, `tabId` and
`picture`; the message waits until the picture is stored.

## Speed

Dragging the divider draws the panel dozens of times a second, and a chat streams beside it.

- **The frame of the page stands outside React** (`parts/seat.js`), so drawing the panel never touches
  the document in it.
- **While the divider is held, the frame keeps its size** (`useResizeQuiet`). A page lays itself out
  once, after the release, also when the pointer is lost or the window loses the focus.
- **The divider belongs to `installDivider`**: a guide line, blue when the panel grows and red when it
  shrinks, and one new width on release.
- **Hover and the active entry are CSS**, not state.
- **The list is read again every 6 seconds** and drawn only when it differs (`sameLibrary`).
- **The annotation layer measures nothing until its mode is on.**

## How to check

```sh
node --test artifact-panes/test/*.test.mjs   # host, panel, annotations, queue, questionnaire
node artifact-panes/test/page-chrome.mjs     # pages in a private real Chrome
```

By eye, in DSH with and without the theme Claude Style, light and dark: the header, the chip with
its list, the card, a sent message, a page that changes while you type in it.
