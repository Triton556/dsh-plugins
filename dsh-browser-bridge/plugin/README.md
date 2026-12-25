# DSH Browser Bridge

Agents work in the Chrome you already have open, with your sign-ins, each in its own background
tabs. You comment on web pages, and the comments come to the message box. Windows and macOS.

## Comment on a page

Press the button of the extension in Chrome (a blue speech bubble with a pointer), click a place,
write what you want. Esc or a second press ends it. The comment waits at the message box with a
picture of the place; you can change it there, remove the picture, or delete it.

## Which tools agents get

- **As it comes, one: `browser_run`.** The agent writes a short program that does several things at
  once. In our trials that took half the steps and a quarter of the tokens. Only this tool can
  download, drag, make PDF and video, show a site as on a phone, and read the errors and failed
  requests of a site.
- **Or nineteen separate ones**, one for each kind of step, as in version 2.0: `browser_open`,
  `browser_click`, `browser_fill` and so on. For models that do not get along with programs.

**Separate browser tools** in the list of components of this plugin switches between them. It works
at once and for all chats. Agents get one set or the other: when they had both, they chose badly.
You can also ask an agent, who does it like this:

```
plugin_manager {"action": "set_plugin", "target": "include:browser-bridge-separate-tools", "enabled": true}
```

## Close a site to agents

In `<DSH_HOME>/profiles/<profile>/cordis.patch.yml`, then restart DSH:

```yaml
- id: browser-bridge-tools
  config:
    blockedSites: [mybank.example]     # agents neither read nor act here
    readOnlySites: [mail.example.com]  # agents only read here
```

A site covers its subdomains. The browsing history stays closed until you open it: right click on
the button of the extension, **Options**.
