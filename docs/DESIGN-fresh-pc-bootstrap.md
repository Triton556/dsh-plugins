# Design: reproduce this DSH setup on another PC from this repository

Status: implemented in `bootstrap/`; verified locally (file-level installer,
idempotent re-run), live install on a fresh PC still to be done.

Goal: with only this repository and a fresh DSH install, a person (or the agent
inside DSH) can reproduce the working setup of this machine: the harness-level
agent instructions, the three plugin bundles, the browser-extension side, and the
profile settings that shape the UI and the model list.

Non-goals: moving credentials, session history, the knowledge-base vault or the
KB queue; making the browser extension install without the user's hands; turning
this repository into an npm package.

## Verified inventory (2026-11-23)

What a fresh PC already gets from the repository today:

| Piece | In the repo | State on a fresh PC |
| --- | --- | --- |
| `artifact-panes`, `dsh-computer-use` | yes, package dirs | install with `plugin_manager install_bundle`, absolute directory |
| `dsh-browser-bridge` | yes: `plugin/`, `bridge.mjs`, `extension/`, `host/NativeHost.cs`, `build.ps1`, `install-host.ps1`, `check.ps1` | plugin installs from `plugin/`; the repo clone must stay next to it (the plugin spawns `../bridge.mjs`); host `.exe` is built on the target |
| Repository rules | `AGENTS.md` at the clone root | picked up only when the clone is the workspace |
| Harness instructions | **no** | `$DSH_HOME/AGENTS.md` is machine/profile state (11 667 bytes today, with an Agent Playbook 3.1.4 block) |
| Custom skills | **no** | `$DSH_HOME/.dsh/skills/`: `kb-curate`, `kb-find`, `kb-save`, `kb-status`, `kb-sync`, `you-are-brain`, `agent-sessions`, `computer-use` (0.1 MB total) |
| KB runtime | **no** | `$DSH_HOME/.dsh/runtime/memory/SYSTEM/{scripts,workflows,examples}` (0.12 MB) — what `kb-*` skills call |
| Skin `dsh-claude-style` | **no** | npm package 0.19.7, MIT, by Nwflower (3.2 MB installed) |
| Profile settings | **no** | `profiles/desktop/cordis.patch.yml`: UI flags, default model, skin config, `llm-pi-ai` providers and model list, subagent allow-list, locale `en`, `busyEnter: steer` |
| Credentials | must stay out | `$DSH_HOME/.credentials.yaml` (487 B), `.env` (empty) |

Other verified facts that shape the plan:

- `dsh` CLI exists (`…\runtime\cli\bin\dsh.cmd`); `dsh plugin --profile <name> add <pnpm-args>`
  forwards to pnpm in the profile directory. `plugin_manager install_bundle` is the
  agent-side equivalent and reports `application`/`warnings`.
- A profile bundle installs by adding the dependency; its `dsh.bundle.patch` is
  applied automatically — the profile's own patch needs no bundle row
  (`artifact-panes` proves it: dependency + `include:artifact-panes` only).
- The browser bridge currently has a real defect that this work must also fix on
  the target: UTF-8 BOM in `dsh-browser-bridge/plugin/package.json` and
  `cordis.patch.yml` made the bundle fail to load (`rows: []`). Fixed in the working
  tree, not committed yet.
- `artifact-panes/index.js` carries this machine's paths: `bootLog` and
  `dividerDiagLog` point into `C:/Users/Danil/…`, and the closed-workspace index
  falls back to `F:/DeepSeek-Harness/data` when `DSH_HOME` is unset.
- Build prerequisites for the bridge: .NET Framework 4 `csc.exe` at the fixed path,
  Node 20+ for `genkey.cjs` (only when the manifest is absent — it is committed, so
  the extension id stays stable).

## Decisions to take (recommended option first)

**B1. Payload layout.** Add one top-level `bootstrap/` directory rather than
scattering files:

```
bootstrap/
  README.md        human: prerequisites, the three user actions, how to verify
  INSTALL.md       agent runbook: exact order, commands, checks, what it must not do
  install.ps1      idempotent file-level installer (see B5)
  AGENTS.md        copy of $DSH_HOME/AGENTS.md, with placeholders (B3)
  profile/
    cordis.patch.yml   the nine user sections, no secrets
    plugins.txt        plugin specs: three local package dirs + the skin
    env-required.txt   names of required environment variables
  skills/          optional copy of the eight skills
  runtime/         optional copy of .dsh/runtime/memory/SYSTEM
```

Alternative rejected: keeping this knowledge only in `docs/` — the agent would
re-derive it every time and drift.

**B2. Plugin installation is agent-driven.** The runbook tells the agent to run
`plugin_manager install_bundle` for `bootstrap/plugins.txt` entries (three package
directories of the clone plus the skin), then verify with `list_bundles` and
`dsh --profile <p> --dump-config`. The CLI path (`dsh plugin --profile <p> add …`)
is documented as the fallback for a machine without an agent. Rejected: a script
that runs pnpm itself — a second, unaudited path into the profile, and the tool
already reports whether the change became live.

**B3. `AGENTS.md` is shipped as a template, not a raw copy.** Its two machine
paths (`C:/Users/Danil/Documents/Codex/personal-knowledge`, and the
`F:/DeepSeek-Harness/data/.dsh/harness-policy.json` line) are replaced by
`__MEMORY_ROOT__` and `__DSH_HOME__`; `install.ps1` substitutes
`$env:USERPROFILE\Documents\Codex\personal-knowledge` and `$env:DSH_HOME` unless
`-MemoryRoot` says otherwise. The target file is backed up as
`AGENTS.md.<stamp>.bak` and only replaced with `-Force`. The Agent Playbook block
(lines 22–38 today) is copied verbatim: it is text in the same file, and
`harness-install.json` records the hashes of the files this repository also ships.
Rejected: copying verbatim — it silently breaks on a PC whose username differs.

**B4. The skin is an npm dependency, pinned in `plugins.txt`.** Nothing
third-party is copied into the repository; the version bump is a one-line change.
The profile's `ui-skin-claude-style` config block travels in the profile patch, so
the look is reproduced even though the package comes from a registry.

**B5. `install.ps1` does only file-level, reversible work.** Flags: `-ClonePath`
(default: the path the script itself is in), `-MemoryRoot`, `-Force`,
`-WithSkills`, `-SkipBuild`, `-DryRun`. It: checks prerequisites (Node, PowerShell,
`csc.exe`, `$env:DSH_HOME`, profile dir), builds the host and runs `check.ps1`,
copies `AGENTS.md` (B3) and optionally `skills/` + `runtime/` (merged, never
deleted), merges the profile patch (B6), and prints the user actions. It never
installs plugins, never writes credentials, never touches the browser or registry.

**B6. Profile patch: append missing `- id:` sections, never rewrite the file.**
The nine sections are appended in order when their id is absent; an existing id is
left alone and reported. Backup before the first write. Rejected: replacing
`cordis.patch.yml` — it would drop anything the target machine already had.

**B7. Browser extension: scripted up to the point where the user must act.**
`install.ps1` builds `NativeHost.exe` and runs `check.ps1`; it prints, with the
resolved paths, the three actions only the user may take: load
`extension/` unpacked in `chrome://extensions`, run `install-host.ps1` (writes the
HKCU native-messaging registration), restart DSH. Rejected: running
`install-host.ps1` from the installer — the repository's hard rule says the agent
must not write that registry key on its own initiative.

**B8. Portability fixes in `artifact-panes`.** Replace the two hard-coded log paths
with `$env:DSH_HOME\artifact-panes-logs\…` (or `%TEMP%` when unset) and drop the
`'F:/DeepSeek-Harness/data'` fallback in favour of "no index" when `DSH_HOME` is
unset. Same commit as the bootstrap, because the bootstrap is what makes the
package run on another machine.

**B9. Install location is fixed after installation.** The profile links the three
package directories, so the clone is the installation. The runbook requires a
stable path (default `%USERPROFILE%\Documents\dsh-plugins`) recorded in the profile;
moving or deleting the clone breaks the plugins.

## The three user actions (unchanged by any option)

1. `chrome://extensions` → Developer mode → Load unpacked → `<clone>/dsh-browser-bridge/extension`.
2. `powershell -ExecutionPolicy Bypass -File <clone>/dsh-browser-bridge/install-host.ps1`.
3. Restart DSH after the bundles are installed.

## Verification plan

- Run `install.ps1 -DryRun` and then for real on this machine: the second run must
  change nothing (idempotency), `check.ps1` must still pass, and the profile patch
  must gain no duplicate ids.
- `dsh --profile desktop --dump-config` lists the four bundles; after a restart the
  sessions show `browser_ping` and the audit of `list_bundles` has no
  `operation-error`.
- Optional throwaway-profile test: `dsh bootstrap-test --from-default-profile desktop
  --dump-config` to prove the plugin list installs into a clean profile without
  touching `desktop`. This creates a profile directory; ask before running it.
- Not verifiable from here: a truly fresh Windows PC (missing .NET Framework, no
  Node, different drive, no network for npm). The runbook must state each check the
  user will see.

## Risks

- The profile patch is personal configuration; a merge bug can change the target's
  model list or locale. Backups plus id-only appends keep it reversible.
- `AGENTS.md` placeholders must cover every machine path, or the KB skills fail
  quietly on the target. A dry run prints the substitutions.
- The clone path is load-bearing: links break if it moves after installation.
- The skin's npm install needs network and a registry that has `dsh-claude-style`;
  a machine behind Artifactory points `plugins.txt` at the spec that registry
  serves. Remaining risk, accepted.

## Delivered (2026-11-23)

- `bootstrap/install.ps1` — flags `-DryRun`, `-Force`, `-WithSkills`, `-NoProfile`,
  `-SkipBuild`, `-ClonePath`, `-DshHome`, `-ProfileName`, `-MemoryRoot`; builds the
  host, writes/merges the files, prints the three user actions; idempotent.
- `bootstrap/AGENTS.template.md` — the harness instructions with the two
  placeholders.
- `bootstrap/profile/cordis.patch.yml` — five UI/skin/locale sections.
- `bootstrap/profile/plugins.txt` — three local package dirs + the npm skin spec.
- `bootstrap/skills/` — the eight custom skills (108 KB), installed with `-WithSkills`.
- `bootstrap/INSTALL.md`, `bootstrap/README.md` — agent runbook and human view.
- Root `AGENTS.md` / `README.md` — layout entry, fresh-machine section, setup row.
- `artifact-panes/index.js` — diagnostic logs now live under
  `$DSH_HOME/.dsh/artifact-panes` (no log at all without `DSH_HOME`), and the closed
  workspace index no longer falls back to a hard-coded `F:/DeepSeek-Harness/data`.
- `dsh-browser-bridge/plugin/{package.json,cordis.patch.yml}` — UTF-8 BOM removed;
  the bundle loads again.

## Verification status

- Local: `install.ps1 -DryRun`, a real run against a throwaway `DSH_HOME`, and an
  idempotent re-run (see the turn report); `artifact-panes` suite 6/6.
- Not verified: a real fresh Windows PC, the Artifactory registry path, and the
  user's three actions. The runbook states each check the user will see.

## Decisions taken (2026-11-23)

- **Skills**: ship the eight skill directories under `bootstrap/skills/`, install
  them only with `-WithSkills`. The KB *runtime* copy under
  `$DSH_HOME/.dsh/runtime/memory/SYSTEM` is **not** shipped: the `kb-*` skills call
  the vault's own `SYSTEM/scripts`, so that copy is playbook hook state, not part of
  a DSH install.
- **`AGENTS.md` naming**: the template is `bootstrap/AGENTS.template.md`, not
  `AGENTS.md` — DSH loads every `AGENTS.md` below the workspace root, so the
  template would otherwise be applied to work under `bootstrap/` with its
  placeholders unreplaced.
- **Profile scope**: only the UI and skin sections travel —
  `ui-settings-account`, `ui-chat`, `ui-settings`, `ui-skin-claude-style`,
  `locale` (preference `en`). The default model, `llm-pi-ai` providers and the
  subagent model allow-list stay local to each machine.
- **Paths**: `AGENTS.template.md` carries `__MEMORY_ROOT__` and `__DSH_HOME__`;
  `install.ps1` substitutes `%USERPROFILE%\Documents\Codex\personal-knowledge` and
  `$DSH_HOME`.
- **Skin**: npm spec `dsh-claude-style@0.22.0`, **not vendored** (owner's final
  call: a work machine behind Artifactory should use its own registry; if the spec
  installs, fine, if not, that machine installs its equivalent). On this machine
  the profile was updated 0.19.7 → 0.22.0 on 2026-11-23 via
  `dsh plugin --profile desktop add dsh-claude-style@0.22.0`.
- **Licence**: nothing third-party is redistributed, so no vendoring licence
  question remains. 0.22.0 keeps every config key the profile uses; `engines.dsh
  >=0.2.2-rc.3` fits this host (0.2.2-rc.5).
