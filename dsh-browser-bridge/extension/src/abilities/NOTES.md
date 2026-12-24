# Abilities

Downloads, dragging, messages and requests of a page, phone view, PDF, video, browsing
history. Each is one file that
brings its own commands and, if it listens to a tab, a `session(tab)` function. `index.js`
names them; nothing else in the extension knows of them, so one can be taken out again.

To add one: the file here, a function in `plugin/program/api.js`, its command in `OPS` of
`plugin/program/run.mjs`, a line in `help.txt`, a case in `test/program-e2e.mjs`. The line in
the help is the price: every agent pays for it in every step. A rare ability gets a few words.

What must stay true:

- **Commands that act go through `actOnTab`**, those that only read through `readTab`. These
  hold the queue of the tab, the control by one agent, and the site rules.
- **A download belongs to a tab only through the debugger event.** Chrome's list of downloads
  has no tab. `Page.downloadWillBegin` and the entry in the list come within a millisecond.
- **A file is moved into the working folder by the plugin, not by Chrome.** An extension cannot
  choose the folder. Nothing is written over; if the name exists, the step is refused before
  the click.
- **The browser's own drag is always held back** (`Input.setInterceptDrags`). Otherwise Chrome
  starts a real drag on the user's screen.
- **Addresses lose the values of keys** before they reach an agent (`withoutSecrets`), and
  headers and bodies of requests are not read at all.
- **An object in a console message is written out with `throwOnSideEffect`**, so looking at it
  cannot run code of the page.
- **A phone tab and a tab that is filmed keep their debugger session** (`tab.keep`), because
  Chrome ends both together with it.
- **A film keeps the last picture of every short moment.** Taking every fourth picture lost the
  one before a pause, and with it what a click had done.
- **The history is opened by the user alone**, in the options of the extension, where Chrome
  asks once more. It is an optional permission, so nobody is asked for it at the installation.
