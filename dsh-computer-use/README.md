# dsh-computer-use

Complements to the built-in DSH computer use. The built-in `cua_run_code`
(Settings -> Computer use) works in desktop apps: clicks, keys and text in the
background, and the real mouse and keyboard after the user agreed. This plugin
adds what it lacks: pictures of covered windows, OCR, video and frame
recording, clipboard, parked launch, moving and parking windows, waiting for
windows. It sends no input of its own.

Every tool returns `{ ok, text }`; screenshots and clips also carry an inline
attachment, so the chat shows the picture without a second tool call.

## Which stack to use

1. Native apps -> `cua_run_code`.
2. Web pages in the user's browser -> `browser_*` (`dsh-browser-bridge`); never
restart Chrome with `--remote-debugging-port`.
3. OCR, video/record, clipboard, parked launch, occlusion-proof window
   screenshots -> `computer_*` below.
4. Real mouse/keyboard -> `cua_run_code` with `useSystemInput: true`; DSH asks
   the user at the first such call of a chat.

The same rule is injected into the system prompt (`tool:computer-use` section).

## What it registers (9 tools)

| Tool | What it does |
| --- | --- |
| `computer_windows` | Top-level windows: pid, process, title, size, hwnd |
| `computer_shot` | Window screenshot (`method: "print"`, works while covered) or a screen copy, optional region crop |
| `computer_ocr` | Windows OCR, offline, for canvas/video frames |
| `computer_video` | Short clip of one window (mp4 or animated gif) |
| `computer_record` | Frame sequence of one window (occlusion-proof) |
| `computer_clipboard` | Read or set the clipboard |
| `computer_launch` | Start an app; `park: true` keeps it off every monitor |
| `computer_wait` | Wait for a window or a UI element instead of polling |
| `computer_window` | Move/resize/min/max/park/untopmost a window |

Removed as duplicates of the built-in: `computer_click`, `computer_drag`,
`computer_type`, `computer_key`, `computer_scroll` with their on-screen
indicator (0.3.0), and before that `computer_uitree`, `computer_ui_action`,
`computer_focus`, `computer_tabs` and `computer_tab`.

## Install

Windows only; `bootstrap/INSTALL.md` in the root of the repository installs it with the other
plugins. It needs PowerShell 5.1 or newer and Node 20 or newer; FFmpeg on `PATH` only for clips.

## Silent launches

`computer_launch { park: true }` starts a Chromium with
`--window-position=-6000,-6000` and moves other apps off-screen as soon as their
window appears. A parked window still renders for `computer_shot`
(`method: "print"`), so it stays inspectable while never covering the user.

## Boot contract

After a restart the plugin appends one line to
`%TEMP%/dsh-computer-use.log`:

```
<ISO timestamp> pid=<pid> registered <n> tools
```

A missing line means the tools service was unavailable when the bundle applied.

## Verification suites

`node tools/contract.mjs`, `node tools/attachment-retry.mjs` (needs FFmpeg) and
`tools/capture-contract.ps1` run without touching the desktop.
`node tools/live.mjs` tries every tool on a small window of its own (Windows).

## Screenshots and clips appear in the chat

`computer_shot` and `computer_video` return a file path, and the plugin attaches
the image (or the gif, or an mp4 poster frame) to the tool result, so the picture
appears inline.
