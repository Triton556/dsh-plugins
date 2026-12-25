# Installing on a new computer: for the agent

Works the same on Windows and macOS. The user has asked for this installation, so the commands
below may register the browser host. Two steps stay with the user: loading the extension and
restarting DSH, because you run inside it.

## 1. Look

- `node --version` is 20 or newer, `git --version` works, Google Chrome is installed. If
  something is missing, tell the user what to install and wait.
- The clone lives in a place that stays, such as `Documents/dsh-plugins`:
  `git clone https://github.com/Triton556/dsh-plugins`. If it exists already, use it.
- The shell of a DSH session knows `DSH_HOME`. Elsewhere pass `--home=<folder>`. The profile is
  `desktop` unless `DSH_PROFILE` or `--profile=<name>` says otherwise.

## 2. Install

```
node bootstrap/dsh-plugins.mjs install
```

Run it outside the sandbox of the shell: add `sandbox_permissions: "danger-full-access"` and a
justification such as "The user asked to install the DSH plugins". DSH asks the user once.

It writes the files for Chrome, registers the native host for this user, installs the skill
`dsh-plugins-update`, and prints what is left for you and for the user.

## 3. Add the plugins

"Left for you, the agent" has one `plugin_manager` call for every missing plugin. Make them.
Ask first whether the user wants the Claude-style skin; what they do not want goes into
`--without=<plugin>` and is not offered again until somebody passes `--with=<plugin>`. Existing
settings, skills and `AGENTS.md` of this computer stay untouched.

If a company registry serves npm packages, use its address for the npm line.

## 4. Hand over to the user

Ask for both in one message:

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → the folder
   `dsh-browser-bridge/extension` in the clone (give the full path).
2. Restart DeepSeek Harness.

## 5. Check in the next session

`node bootstrap/dsh-plugins.mjs check`, again outside the sandbox, ends with `Ready.` and names the
version of every plugin. Then open a page with `browser_run`, read it, and close it. Tell the user what works, and that "update the plugins from the
repository" is all they need to say later.

## When something is off

| What you see | What to do |
| --- | --- |
| `BROWSER_NOT_RUNNING` | Chrome is closed, or the extension is off or not loaded. If it comes and goes while Chrome is open: the lines `stop` and `extension` in `dsh-bridge.log` in the temporary folder say why |
| `left out by the user: <plugin>` | It was declined or removed here before. If the user wants it now: `install --with=<plugin>` |
| `Chrome already uses the bridge of another copy` | The user decides which clone to keep. To switch to this one: `install --take-over` |
| `PROTOCOL_MISMATCH` | An old part is still running: Reload in `chrome://extensions`, then restart DSH |
| The model writes poor programs for `browser_run` | The user may prefer the separate tools: `plugin_manager {"action": "set_plugin", "target": "include:browser-bridge-separate-tools", "enabled": true}`, or the switch on the page of the plugin |
| `FILE_UNREACHABLE`, or macOS asks whether DeepSeek Harness may read the Downloads folder | A page's file lies in Downloads and DSH may not take it from there. The user allows it: System Settings, Privacy & Security, Files and Folders, DeepSeek Harness, Downloads Folder |
| macOS asks whether Chrome may start "node" or "sh" | It starts the host of this bridge; the user allows it |
| A plugin does not load, `Unexpected token` | A `package.json` was saved with a byte order mark; restore it with git |
