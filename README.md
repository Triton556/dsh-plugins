# DSH plugins

Plugins for **DeepSeek Harness (DSH)**, a desktop app for agents. What is new:
[CHANGELOG.md](CHANGELOG.md).

## What is inside

| Plugin | What it does |
|---|---|
| [`dsh-browser-bridge`](dsh-browser-bridge/) | Agents work in the Chrome you already have open, each in its own background tabs, with one tool: `browser_run` takes a short program. The nineteen separate tools of version 2.0 are [one switch away](#one-browser-tool-or-nineteen). You comment on places of a web page, and the comments come to the message box. No debugging port, no restart. Windows and macOS |
| [`artifact-panes`](artifact-panes/) | HTML pages of the agent beside the chat. They keep your place and your words while the agent changes them, and hand your answers to the chat. Annotations on anything in the panel. Windows and macOS |
| [`dsh-computer-use`](dsh-computer-use/) | Complements to the built-in computer use: pictures of covered windows, OCR, recording, clipboard, off-screen launch, window control. Windows only |

The installer also offers the skin `dsh-claude-style`, which comes from npm, not from here.

| Folder | What it holds |
|---|---|
| [`bootstrap/`](bootstrap/) | Install, update, check and go back |
| [`docs/`](docs/) | Plans, research and test records, each as of its date |
| [`tools/`](tools/) | Helpers for the owner's computer: `cua/asar.mjs` looks into an Electron `app.asar`, `health/` collects crash records on Windows |

Agents working in this repository: read [`AGENTS.md`](AGENTS.md) first. It carries
the working rules (research, design, approval, reporting) and the build/verify
steps for every package here.

## Install and update

Ask a DSH agent to install this repository as [`bootstrap/INSTALL.md`](bootstrap/INSTALL.md)
describes. Later say "update the plugins from the repository". Details:
[`bootstrap/README.md`](bootstrap/README.md).

## One browser tool or nineteen

Agents drive Chrome with one tool, `browser_run`. If a model does not get along with it, open
**Plugins → DSH Browser Bridge** in DSH and switch on **Separate browser tools**: agents then have a
tool for each kind of step instead (`browser_open`, `browser_click`, `browser_fill`, …). Or tell an
agent "switch the browser bridge to the separate tools". The same switch leads back. What each set
can do: [the page of the plugin](dsh-browser-bridge/plugin/README.md).

## `dsh-computer-use` in detail

Registered as a bundle in the desktop profile; every tool returns `{ ok, text }`,
and screenshots/clips also return an inline attachment so the image shows up in the
chat.

The built-in DSH computer use (`cua_run_code`) is the primary desktop stack for
native apps; this package only complements it (9 tools).

**Observation** — `computer_windows`, `computer_shot` (window-relative crops,
occlusion-proof `PrintWindow` capture), `computer_ocr`, `computer_clipboard`,
`computer_wait`, `computer_record`, `computer_video` (`mp4`, or an animated `gif`
that the chat can display).

**Windows and apps** — `computer_window` (move/resize/min/max/topmost/untopmost/
park), `computer_launch` (optional off-screen start).

**Clicks and keys** belong to `cua_run_code`, which asks the user once per chat before it
takes the real mouse or keyboard. This package had tools of its own for that until 0.3.0.

**Web pages** belong to [dsh-browser-bridge](dsh-browser-bridge/). Do not start a browser with a
remote debugging port.

Design notes worth knowing:

- screenshots of a covered Chromium/Electron window are captured with
  `PrintWindow(PW_RENDERFULLCONTENT)`; ffmpeg's `gdigrab` records black for those;
- recordings are assembled from `PrintWindow` frames, because GPU-composited
  windows are invisible to `gdigrab`;
- occluded Chromium windows throttle timers and `requestIdleCallback`, so
  `computer_launch` can start a browser parked at `-6000,-6000` where it is fully
  scriptable but never covers the user's work;
- free text travels through a UTF-8 file, so quotes, backticks and Cyrillic survive
  PowerShell command-line parsing.

## Verification

Run the portable regression suites from the repository root:

```sh
node --test artifact-panes/test/*.test.mjs dsh-browser-bridge/test/*.test.mjs bootstrap/test/*.test.mjs
node artifact-panes/test/page-chrome.mjs        # artifacts in a private real Chrome
node dsh-browser-bridge/setup.mjs prepare --channel=dev
node dsh-browser-bridge/setup.mjs register --channel=dev   # once on a computer
node dsh-browser-bridge/test/e2e.mjs            # the separate tools in a private Chrome
node dsh-browser-bridge/test/program-e2e.mjs    # browser_run and the comments
node dsh-computer-use/tools/contract.mjs
node dsh-computer-use/tools/live.mjs           # every tool on a window of its own, Windows only
```

The first round of tests, with its Windows follow-up, is kept in
[docs/qa](docs/qa/plugin-reliability.md).

## License

Private tooling of the author; treat it as MIT unless a file says otherwise.
