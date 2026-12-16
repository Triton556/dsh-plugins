---
name: computer-use
description: Choose the right desktop-control stack and use the dsh-computer-use complements - occlusion-proof window screenshots, OCR, video/frame recording, clipboard, parked launch, window move/park, waiting for windows, and real mouse/keyboard as a fallback when the built-in cua_run_code input fails. Use when a task needs a real GUI or a screenshot of another app.
---

# Computer use

The built-in DSH computer use (`cua_run_code`, Settings -> Computer use) is the
**primary** stack: background accessibility tree, invoke/setValue, PostMessage
input, per-app consent. The `dsh-computer-use` bundle only adds what the
built-in lacks on this machine.

## Choose the tool

1. **Native apps** -> `cua_run_code` (accessibility tree, `invoke`, `setValue`,
   background input).
2. **Web pages in the user's browser** -> `browser_*` tools of
   `dsh-browser-bridge` (`browser_tabs`, `browser_claim`, `browser_ax`,
   `browser_click`, `browser_type`, `browser_navigate`, `browser_shot`, ...).
   Never restart Chrome or Edge with `--remote-debugging-port`: a restart drops
   session cookies and open tabs.
3. **OCR, video/frame recording, clipboard, parked launch, occlusion-proof window
   screenshots, window move/park, waiting for a window** -> `computer_*` tools
   (`computer_ocr`, `computer_video`, `computer_record`, `computer_clipboard`,
   `computer_launch`, `computer_shot`, `computer_window`, `computer_wait`,
   `computer_windows`).
4. **Real mouse/keyboard** (`computer_click`, `computer_type`, `computer_key`,
   `computer_scroll`, `computer_drag`) -> **fallback only**: when `cua_run_code`
   input had no effect (WPF/UWP/WinUI ignore PostMessage input) or the user asked
   for whole-screen control.

Every `computer_*` tool returns `{ ok, text }`; screenshots and clips also carry
an inline image.

## Recipes

**Screenshot a covered window**: `computer_windows` to find it, then
`computer_shot { window, method: "print" }` - captures the window even when other
apps cover it (Chromium/Electron render themselves into a DC). Never raise a
window just to look at it.

**Screenshot only a region** (small image, less context):
`computer_shot { window, method: "print", x: 300, y: 100, width: 400, height: 200 }`

**Watch motion over time** (occlusion-proof):
`computer_record { window, frames: 12, interval: 150, dir: "C:/tmp/frames" }`
then read a few frames, or `computer_video { window, format: "gif" }` for an
inline clip.

**Wait instead of polling**:
`computer_wait { window: "Claude", text: "Sign in", timeout: 15000 }`

**Read text without OCR**: copy it (for example with `cua_run_code`), then
`computer_clipboard` returns the clipboard text.

**OCR** (canvas, video, games): `computer_ocr { path: "<png>" }` - Windows OCR,
no network.

## Launch without covering the user

`computer_launch` takes `park: true`: Chromium gets `--window-position=-6000,-6000`
so its window is born off every monitor, and other apps are moved off-screen as
soon as the window appears. A parked window still renders for `computer_shot`
(`method: "print"`), so it stays usable without ever appearing on screen.
`computer_window { op: "park" | "unpark" | "move" | ... }` moves it later.

## Real-input fallback

Use only after `cua_run_code` input had no visible effect, or on request:

- With `window`/`pid` the window is focused first and coordinates are
  window-relative; this takes focus from the user.
- Without a target the input goes to the whole screen and needs
  `user_ready: true`, after asking the user to leave the machine alone.
- Pass the `frame_id` of the `computer_shot` the coordinates came from;
  `STALE_FRAME` means take a new screenshot.
- Non-ASCII typing: `computer_type { text: "caf\u00e9", unicode: true }`.
- ESC stops the run; the next call reports `STOPPED` once.

## Limits

- Chromium throttles rendering for occluded and hidden windows: such a window can
  stop painting until it is visible; prefer `method: "print"` over a screen copy.
- Mouse/keyboard go to the real desktop - do not fight the human for the cursor.
