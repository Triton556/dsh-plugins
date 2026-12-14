# Bootstrap: this DSH setup on a fresh Windows PC

The repository installs itself in four pieces: three plugin bundles from this
clone, the Claude-style skin from npm, the harness-level agent instructions, and
the optional custom skills. The browser bridge is built here and finished by hand
(the extension and its native-messaging registration are the user's actions).

## Quickstart

```powershell
git clone https://github.com/Triton556/dsh-plugins "$env:USERPROFILE\Documents\dsh-plugins"
cd "$env:USERPROFILE\Documents\dsh-plugins"
powershell -ExecutionPolicy Bypass -File bootstrap\install.ps1 -DryRun   # look first
powershell -ExecutionPolicy Bypass -File bootstrap\install.ps1           # then apply
```

Then ask the DSH agent to follow `bootstrap/INSTALL.md` (it installs the bundles
with `plugin_manager`), or do the four installs from the Plugins page yourself.
Finish with the three actions only you can take:

1. `chrome://extensions` → Developer mode → **Load unpacked** →
   `<clone>\dsh-browser-bridge\extension`
2. `powershell -ExecutionPolicy Bypass -File <clone>\dsh-browser-bridge\install-host.ps1`
3. Restart DSH

Verify: `check.ps1` prints "all checks passed", `browser_ping` exists, the
Artifacts tab and the skin look right.

## What lands where

| Piece | Source | Destination |
| --- | --- | --- |
| `artifact-panes`, `dsh-computer-use` | this clone | profile dependency (linked to the clone) |
| `dsh-browser-bridge` | `dsh-browser-bridge/plugin` | profile dependency (linked to the clone) |
| native host | `dsh-browser-bridge/host/NativeHost.cs` | `host/NativeHost.exe`, built on the target |
| skin | npm `dsh-claude-style@0.22.0` | profile dependency |
| agent instructions | `bootstrap/AGENTS.template.md` | `$DSH_HOME/AGENTS.md` |
| custom skills | `bootstrap/skills/` | `$DSH_HOME/.dsh/skills/` (with `-WithSkills`) |
| UI / skin / locale settings | `bootstrap/profile/cordis.patch.yml` | profile `cordis.patch.yml` (missing ids appended) |

## What is deliberately not here

- Credentials: `.credentials.yaml`, `.env`, browser sessions — set up per machine.
- The knowledge-base vault and the hourly sync task: the `kb-*` skills call the
  vault's own scripts, so `-WithSkills` only makes sense on a machine that has it.
- The default model and provider list: those stay local; this repository ships the
  UI layer only. On a new machine, pick the model in Settings.
- Session history, workspaces, storage and the plugin caches.

## Where the clone lives

The profile links the package directories, so the clone **is** the installation:
keep it at the same path after installing (default
`%USERPROFILE%\Documents\dsh-plugins`) and do not delete it. Moving it breaks the
three linked bundles; the browser-bridge plugin also spawns `bridge.mjs` from the
repository root.

Behind an internal registry (Artifactory), change the npm line in
`bootstrap/profile/plugins.txt` to the spec that registry serves.

Design and trade-offs: `../docs/DESIGN-fresh-pc-bootstrap.md`.
Agent runbook: `INSTALL.md`.
