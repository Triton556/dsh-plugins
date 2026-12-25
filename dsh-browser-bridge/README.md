# DSH Browser Bridge

Lets DeepSeek Harness agents work in the Chrome you already have open, with your
sign-ins. Several agents can work at the same time, each in its own background tab,
while you keep using the browser. Windows and macOS, Google Chrome 125 or newer.

## What you see

- **A coloured tab group per agent**, for example `A1 · price check`, with the tabs it
  opened. Your own tab stays where it is when you lend it to an agent.
- **A badge `A1`** on the extension icon of every tab an agent controls.
- **A line under the message box in DSH**: which agent holds which tab.
- **Chrome's bar "started debugging this browser"** while an agent works. **Cancel** on it
  stops the agents: they ask you before they continue.
- **Your comments on a page**: press the button of the extension (a blue speech bubble with a
  pointer), click a place, write what you want. **Done**, Esc or a second press ends it. The comment waits at the message box in
  DSH with a picture of the place, in which other filled fields are painted over. There you can
  change it, remove the picture, or delete it.
  Until DSH has it, Chrome keeps it, also when you close Chrome. If the extension runs in two
  Chrome profiles at once, DSH gets the comments of the one it works with; the others follow
  when that one is closed.
- When an agent finishes, its tabs stay open in a grey folded group `✓ price check`.

## Install

Needs Node 20 or newer. One time:

```
node setup.mjs register
```

Then in `chrome://extensions` switch on **Developer mode**, press **Load unpacked** and
choose the folder `extension` next to this file. To upload local files, also switch on
**Allow access to file URLs** if the extension asks for it.

Add the plugin folder `plugin` to your DSH profile and restart DSH. Check:

```
node setup.mjs check
```

Every failed line names the next step. Keep this folder where it is: Chrome and DSH use
the files from here.

## Settings

**One tool or nineteen.** Agents have one tool, `browser_run`, that takes short programs. On the page
of the plugin in DSH (**Plugins → DSH Browser Bridge**) the switch **Separate browser tools** gives
them a tool for every kind of step instead: more steps and tokens, but some models may find it
easier. It works at once, for all chats, and the same switch leads back. An agent turns it with
`plugin_manager {"action": "set_plugin", "target": "include:browser-bridge-separate-tools", "enabled": true}`.

The separate tools open, read, click, fill, type, scroll, upload, answer dialogs and take pictures.
Only `browser_run` can download, drag, make a PDF or a video, show a page as on a phone, and read the
messages, the failed requests and, if you allow it, the history.

**Sites.** In `<DSH_HOME>/profiles/<profile>/cordis.patch.yml`, then restart DSH:

```yaml
- id: browser-bridge-tools
  config:
    blockedSites: [mybank.example]     # agents neither read nor act here
    readOnlySites: [mail.example.com]  # agents only read here
```

A site covers its subdomains. Who sets up profiles by file can write `tools: separate` there as well;
with it the separate tools are what a profile begins with.

## What it can and cannot do

Agents can read pages and frames, click, type, fill forms, drag, scroll, answer page
dialogs, upload files from their working folder, fetch files into it, take screenshots and
save a page as a PDF. For a site you are developing they also see its messages, errors and
failed requests, and can look at it as a phone does. They can film a tab into a `.webm`
file. This is what `browser_run` can do; the separate tools can do less (see Settings). What an agent copies stays with the agent; your clipboard is not touched. They cannot
open Chrome's own pages, the Web Store or PDF files, or read cookies and saved passwords.
The browsing history stays closed until you open it: right click on the icon of the
extension, **Options**.

The bridge keeps agents out of each other's tabs. It is not a wall against other programs:
anything that runs under your account can talk to the bridge, as it can to your files.
Agents act with your sign-ins, so close the sites you want to keep out with `blockedSites`.

The log `dsh-bridge.log` in the temporary folder holds the time, the command, the
tab number and the result code, and when and why the connection to Chrome ended. Addresses, names, values and page text are not written.

## For developers

How it works and what must stay true: [DESIGN.md](DESIGN.md). What agents read:
[plugin/program/help.txt](plugin/program/help.txt), and with the separate tools
[plugin/SKILL.md](plugin/SKILL.md). What people read in DSH: [plugin/README.md](plugin/README.md) and
`README.ru.md` beside it.

```
node --test test/*.test.mjs               # no browser, 10 s
node setup.mjs prepare --channel=dev      # builds a second bridge into dev/
node setup.mjs register --channel=dev     # once, by the owner of the computer
node test/e2e.mjs [--visible]             # a private Chrome with a temporary profile
node test/program-e2e.mjs                 # the same for browser_run, 30 s
```

`node plugin/bridge.mjs '{"op":"status"}'` sends one request by hand.
