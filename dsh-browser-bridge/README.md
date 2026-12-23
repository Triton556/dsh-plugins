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

In the DSH profile, all optional:

```yaml
- id: browser-bridge-tools
  config:
    blockedSites: [mybank.example]     # agents neither read nor act here
    readOnlySites: [mail.example.com]  # agents only read here
```

A site covers its subdomains.

## What it can and cannot do

Agents can read pages and frames, click, type, fill forms, scroll, answer page dialogs,
upload files from their working folder and take screenshots. They cannot open Chrome's own
pages, the Web Store or PDF files, manage downloads, or read cookies, history and saved
passwords.

The bridge keeps agents out of each other's tabs. It is not a wall against other programs:
anything that runs under your account can talk to the bridge, as it can to your files.
Agents act with your sign-ins, so close the sites you want to keep out with `blockedSites`.

The log `dsh-browser-bridge.log` in the temporary folder holds the time, the command, the
tab number and the result code. Addresses, names, values and page text are not written.

## For developers

How it works and what must stay true: [DESIGN.md](DESIGN.md). What agents read:
[plugin/SKILL.md](plugin/SKILL.md).

```
node --test test/unit.test.mjs            # no browser, 5 s
node setup.mjs prepare --channel=dev      # builds a second bridge into dev/
node setup.mjs register --channel=dev     # once, by the owner of the computer
node test/e2e.mjs [--visible]             # a private Chrome with a temporary profile
```

`node plugin/bridge.mjs '{"op":"status"}'` sends one request by hand.
