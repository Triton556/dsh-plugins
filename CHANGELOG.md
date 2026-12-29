# What is new

For people who use the plugins. Every plugin has a version of its own; DSH shows it on the page of
the plugin. Why a line of code is as it is stands in the commits.

## 29 December 2026, second release

**DSH Computer Use 0.3.0**

- The plugin no longer clicks or types. The built-in computer use of DSH does that. Before an agent
  takes your real mouse in a chat for the first time, DSH asks you. The second way to click that the
  plugin had did not ask, and it often failed because its on-screen frame was slow to appear.
- Gone with it: `computer_click`, `computer_drag`, `computer_type`, `computer_key`,
  `computer_scroll`, and the frame with the cursor.
- Still there: pictures of covered windows, reading text in pictures, recording, clipboard, starting
  apps, moving windows and waiting for them.
- Waiting for a text in a window now waits for the text. It used to stop as soon as the window was there.

## 29 December 2026, for DSH 0.4

**Artifact Panes 2.1.0**

- DSH 0.4 names files of a chat by their whole path. Because of that the agent could no longer open or
  read pages in the panel, and an HTML file opened from DSH itself stayed empty. Both work again, in
  DSH 0.3 as well.
- A page has one tab, whether you open it from the list of artifacts or DSH opens it.

**DSH Browser Bridge 2.3.1**, **DSH Computer Use 0.2.1**

- Nothing new to use. All three plugins said that they are only for DSH below 0.4.0, so the final 0.4.0
  would have left them out.

## 25 December 2026, third release

**DSH Browser Bridge 2.3.0**, after a day of work on a Mac

- Chrome may stop the extension at any moment. It is back within a second or two instead of up to a
  minute, and agents go on reading without an error. An action that was under way is still reported
  as uncertain and never sent twice.
- On a busy computer a click on a link could be answered with the old page, or without the file that
  came. It now waits for the page itself.
- A question of a page can still be answered after such a stop.
- After such a stop Chrome's bar about the debugger no longer stays over a page nobody works in.
- The log says why a connection ended.
- A file that macOS does not let DSH take from Downloads gives a clear message after five seconds,
  instead of a program that hangs for three minutes.
- A very long page is printed in parts, with the headings of the rest.
- The command for the switch in the documents is the one DSH takes:
  `include:browser-bridge-separate-tools`.

Press **Reload** on the extension if the installer asks for it.

## 25 December 2026, second release

**DSH Browser Bridge 2.2.0**

- A switch **Separate browser tools** on the page of the plugin in DSH. Off, as it comes, agents
  have `browser_run`; on, the nineteen separate tools of 2.0. An agent can turn it as well.
- The page of the plugin in DSH explains how to use it, in English and Russian.

**Artifact Panes 2.0.0** (the changes came with the release before, which still said 1.0.0)

- A page keeps your place, your words and opened sections when the agent changes the file.
- Errors of a page stand in a line above it and can be handed to the agent.
- Answers from a page wait at the message box; only your own press is an answer.
- Links open: sites in the browser, files in a new tab of the panel.
- Annotations can be changed before they are sent, and the mode stays on for the next place.
- No longer there: commands to the panel through files (`open-request.json`, `ui-command.json`).
  Any program that could write into the workspace could press every button of DSH with them.

**DSH Computer Use 0.2.0**

- No new behaviour; the number had not moved since the first commit. Since then: real input only as
  a fallback to the built-in computer use, a banner before any input, Esc stops it, and the tools
  that DSH has itself are gone.

**All**

- The installer names the version of every plugin.
- The documents describe what the plugins do today.

## 25 December 2026

**DSH Browser Bridge 2.1.0**

- `browser_run`: one tool that takes a short program, instead of nineteen tools.
- You comment on places of a web page in Chrome, with a picture; the comments come to the message box.
- Agents can download, drag, make PDF and video, see a page as on a phone, and read the messages and
  failed requests of a site. The browsing history only if you allow it.
- New icons for the extension and the plugins.

Press **Reload** on the extension if its icon is still a bridge.

## 24 December 2026

**DSH Browser Bridge 2.0.0**

- Written anew for several agents at once, on Windows and macOS.
- One command installs, updates, checks and goes back: `bootstrap/dsh-plugins.mjs`.
