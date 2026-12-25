# Abilities

Downloads, dragging, messages and requests of a page, phone view, PDF, video, browsing
history. Each is one file that brings its own commands and, where needed, `session(tab)` to
listen to a tab and `agentEnded(agentId)` to let go of what it kept for an agent. `index.js`
names them; nothing else in the extension knows of them, so one can be taken out again.

To add one: the file here, a function in `plugin/program/api.js`, its command in `OPS` of
`plugin/program/run.mjs`, a line in `help.txt`, a case in `test/program-e2e.mjs`. The line in
the help is the price: every agent pays for it in every step. A rare ability gets a few words.

What must stay true:

- **Commands that act go through `actOnTab`**, those that only read through `readTab`. These
  hold the queue of the tab, the control by one agent, and the site rules.
- **A download belongs to a tab only through the debugger event.** Chrome's list of downloads
  has no tab. `Page.downloadWillBegin` and the entry in the list come within a millisecond and
  have the same address. Without that address nothing is taken: the nearest entry was once the
  file of another agent.
- **Which click a file belongs to is not known, only when it began.** So the answer tells the
  name the page gave it and all files of the step. A click whose file did not come in time is
  remembered: the next file may belong to it, and that is said.
- **What the user fetches in a tab they lent stays theirs.** Only a file that began during a
  step is taken out of the download folder. One that came later for a waiting click is copied.
- **What became of a file or a film is a known outcome** (`data.settled`, with `clicked` when a
  click was sent). `UNCERTAIN` would send the agent to a page that knows nothing of it.
- **A file is moved into the working folder by the plugin, not by Chrome.** An extension cannot
  choose the folder. Nothing is written over; if the name exists, the step is refused before
  the click.
- **The browser's own drag is always held back** (`Input.setInterceptDrags`). Otherwise Chrome
  starts a real drag on the user's screen.
- **A step undoes what it switched on or pressed, on every way out**, also when a question of
  the page cuts it short: then right after the answer (`whenAnswered`).
- **Whatever shows a page as a picture asks `assertNothingClosed` before and after**: picture,
  PDF and film. In its first moment a frame of another site is not in `listFrames` yet, and
  then it has no place on the page: asked only before, 5 of 12 pictures showed a closed site.
  A film goes on asking, leaves out the moments with a closed site, and says so.
- **A picture of a film is judged by when it was taken** (`shut`, `begin` in `video.js`). Judged by
  when it came, a closed site was in the film as soon as Chrome was more than a second late. So the
  news that a frame begins to load a closed site ends the pictures, and they count again only after
  the site has gone and Chrome has begun anew.
- **Addresses lose the values of keys** before they reach an agent (`withoutSecrets`), after
  "?", "#" and before "@", also those inside messages. Headers and bodies of requests are not
  read at all. The address of an open tab itself is shown as it is.
- **An object in a console message is written out with `throwOnSideEffect`**, so looking at it
  cannot run code of the page.
- **A phone tab and a tab that is filmed keep their debugger session** (`tab.keep`), because
  Chrome ends both together with it. That belongs to the agent: when its control ends, for
  whatever reason, `letGo` clears it.
- **A film is kept until it was fetched**, and no longer than some minutes after the last
  request or the end of its agent. A program that was stopped can ask for it again.
- **The page that makes the file also wakes the worker** (`../backstage/`), so it stays when the last
  film has gone.
- **A film keeps the last picture of every short moment.** Taking every fourth picture lost the
  one before a pause, and with it what a click had done.
- **The history is opened by the user alone**, in the options of the extension, where Chrome
  asks once more. It is an optional permission, so nobody is asked for it at the installation.
