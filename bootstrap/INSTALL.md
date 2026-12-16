# Fresh-machine install: the agent runbook

Goal: reproduce this machine's DSH setup on another Windows PC from this clone.
Read `bootstrap/README.md` first for the human view.

Who does what is not negotiable:

| Step | Who |
| --- | --- |
| clone, file-level install, host build, bundle install, verification | agent |
| load `extension/` unpacked, run `install-host.ps1`, restart DSH | the user |

## 0. Prerequisites (check, do not install silently)

- Windows 10/11 with the DSH desktop app installed and launched at least once.
- `node` 20 or newer on PATH; `git` for the clone.
- The C# compiler `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`
  (ships with .NET Framework 4.x; `build.ps1` fails without it).
- Network access to the configured npm registry for `dsh-claude-style` unless that
  bundle is already present.
- `$env:DSH_HOME` and `$env:DSH_PROFILE` set in the DSH shell environment. The
  installer refuses to guess them.

## 1. Clone to a stable path

The profile links the package directories, so this path is the installation:

```powershell
git clone https://github.com/Triton556/dsh-plugins "$env:USERPROFILE\Documents\dsh-plugins"
```

Do not move or delete the clone afterwards; the browser-bridge plugin also reads
`dsh-browser-bridge/bridge.mjs` from the repository root.

## 2. File-level install

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Documents\dsh-plugins\bootstrap\install.ps1" -DryRun
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Documents\dsh-plugins\bootstrap\install.ps1"
```

It builds `host/NativeHost.exe`, writes `$DSH_HOME/AGENTS.md` from
`bootstrap/AGENTS.template.md` (substituting `%USERPROFILE%` and `$DSH_HOME`),
merges the UI/skin/locale sections into the profile patch, and prints the user
actions. Flags: `-WithSkills` (copy the custom skills), `-NoProfile` (skip the
patch merge), `-SkipBuild`, `-Force` (replace an existing `AGENTS.md`, a backup is
written first), `-DryRun`.

The script never installs plugins, writes the registry, touches the browser or
deletes anything. Re-running it on an installed machine must report "already
identical" / "every section is already present".

## 3. Install the bundles

Read `bootstrap/profile/plugins.txt`. For every `local` line call
`plugin_manager` with `action: install_bundle` and the **absolute** directory as
`target`; for the `npm` line pass the spec as `target`:

```
install_bundle  <clone>\artifact-panes
install_bundle  <clone>\dsh-computer-use
install_bundle  <clone>\dsh-browser-bridge\plugin
install_bundle  dsh-claude-style@0.23.2
```

For every `official` line call `plugin_manager` with `action: set_bundle`,
`enabled: true` and the package name as `target`. These ship with DSH; the
Inspector one also needs a page reload before its lower-right launcher shows.

A bundle that is installed at another version is refused with
`already-installed`; bump it with the CLI instead of removing it:

```powershell
dsh plugin --profile $env:DSH_PROFILE add dsh-claude-style@<version>
```

Record the `application` and `warnings` of every result; they decide whether the
change is live.

## 4. Verify before asking for the restart

- `plugin_manager list_bundles`: the four bundles are `enabled: true`,
  `installed: true`, and none carries an `operation-error`. A bundle with
  `rows: []` and an error did not load — fix it before continuing.
- `dsh --profile $env:DSH_PROFILE --dump-config` lists the rows of the four
  bundles.
- `git -C <clone> status` is clean besides intended changes.

## 5. User actions (never do these yourself)

1. `chrome://extensions` → Developer mode → **Load unpacked** →
   `<clone>\dsh-browser-bridge\extension`.
2. `powershell -ExecutionPolicy Bypass -File <clone>\dsh-browser-bridge\install-host.ps1`
   — it writes the HKCU native-messaging registration for Chrome and Edge.
3. Restart DSH.

## 6. Verify after the restart

- `powershell -ExecutionPolicy Bypass -File <clone>\dsh-browser-bridge\check.ps1`
  → "all checks passed".
- The `browser_ping` tool exists and answers (`host`, claimed tabs).
- A new session's instructions come from the installed `AGENTS.md`; the Artifacts
  tab and the Claude-style skin look as they do on the origin machine.
- `computer_*` tools are present.

## Hard rules

- Never write the native-messaging registry key, the Chrome profile,
  `Secure Preferences` or extension state; those are the user's actions.
- Never restart or kill DSH; the user restarts it.
- Never copy credentials: `.credentials.yaml`, `.env`, session storage and the
  knowledge-base vault stay out.
- Never move the clone after installation, and never delete a bundle directory.

## Troubleshooting

- `Unexpected token '…'` while loading a bundle: `package.json` has a UTF-8 BOM;
  save it without one (`Set-Content -Encoding utf8NoBOM` or a byte-level strip).
- `bridge spawn failed`: the clone was moved, or `bridge.mjs` is missing next to
  `plugin/`.
- `bridge answers ping` fails after following the steps: the extension is not
  loaded, or `install-host.ps1` has not run for this browser.
- The skin looks unstyled: the bundle row exists but the client needs a page
  reload; the host needs a restart.
