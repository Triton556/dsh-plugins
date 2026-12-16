# dsh-computer-use

Complements to the built-in DSH computer use. The built-in `cua_run_code`
(Settings -> Computer use: background accessibility tree, PostMessage input,
per-app consent) is the **primary** desktop stack; this plugin adds what it
lacks: occlusion-proof window screenshots, OCR, video and frame recording,
clipboard, parked launch, window move/park, waiting for windows, and real
mouse/keyboard input as a fallback for apps that ignore PostMessage input
(WPF/UWP/WinUI) or for whole-screen work.

Every tool returns `{ ok, text }`; screenshots and clips also carry an inline
attachment, so the chat shows the picture without a second tool call.

## Which stack to use

1. Native apps -> `cua_run_code`.
2. Web pages in the user's browser -> `browser_*` (`dsh-browser-bridge`); never
   restart Chrome/Edge with `--remote-debugging-port`.
3. OCR, video/record, clipboard, parked launch, occlusion-proof window
   screenshots -> `computer_*` below.
4. Real mouse/keyboard -> `computer_click` etc., fallback only.

The same rule is injected into the system prompt (`tool:computer-use` section).

## What it registers (14 tools)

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
| `computer_click` | Fallback real input: click at a point; window-relative and focused when `window` is given |
| `computer_drag` | Fallback real input: press, move, release between two points |
| `computer_type` | Fallback real input: type text (Unicode mode for non-ASCII) |
| `computer_key` | Fallback real input: SendKeys combo, e.g. `^c`, `{ENTER}` |
| `computer_scroll` | Fallback real input: wheel scroll at a point |

Removed as duplicates of the built-in stack: `computer_uitree`,
`computer_ui_action`, `computer_focus` (use `cua_run_code`) and
`computer_tabs` / `computer_tab` (use `browser_tabs` of `dsh-browser-bridge`
or the built-in accessibility tree). The engine `tools/cua.ps1` still keeps
those actions for the QA matrix (`docs/qa/cua-matrix.mjs`).

## Install on another machine

1. Copy this folder, then add it to a profile bundle (it is already a `link:`
   dependency in Danil's profile). The bundle exposes `index.js` and
   `cordis.patch.yml`.
2. Requirements: Windows (PowerShell 5.1+), Node 20+ for the engine helpers.
3. The PowerShell engine (`tools/cua.ps1`) and the Node helpers in `tools/` are
   bundled with the package, so it stays portable.

## Notes

- Input tools that take over the whole screen need `user_ready: true`; a call
  addressed to one window does not.
- Coordinates with `window` are relative to the full window image at its
  original size; without it they are screen coordinates. A cropped or resized
  attachment must be mapped back before sending input.
- `computer_click` focuses the target window first. Windows that must not be
  raised should be driven through `cua_run_code` (accessibility tree, background
  input), which acts without activating anything.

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

See the [QA runbook](../docs/qa/plugin-reliability.md) for portable contracts
and the Windows checks. The engine requires Windows even when the bundle
mounts successfully on Linux.

## Screenshots and clips appear in the chat

`computer_shot` and `computer_video` return a file path, and the plugin attaches
the image (or the gif, or an mp4 poster frame) to the tool result, so the picture
appears inline.
