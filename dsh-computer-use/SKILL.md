---
name: computer-use-complements
description: "Windows only: what the built-in cua_run_code does not do - pictures of covered windows, OCR, video and frame recording, clipboard, starting an app off-screen, moving and parking windows, waiting for a window, and real mouse and keyboard when background input has no effect."
---

# Complements to the built-in computer use

`cua_run_code` (Settings → Computer use) is the first choice for desktop apps: it reads the
accessibility tree and acts in the background, with the user's consent per app. The
`computer_*` tools start where it ends.

## Choose the tool

| You want to | Use |
| --- | --- |
| Use a desktop app | `cua_run_code` |
| Use a web page in the user's Chrome | `browser_*`, skill `browser-bridge` |
| See a window that others cover | `computer_shot` with `method: "print"` |
| Read text in a picture, a canvas or a game | `computer_ocr` |
| See movement | `computer_record` for frames, `computer_video` for a clip |
| Read the clipboard | `computer_clipboard` |
| Start an app out of the user's way | `computer_launch` with `park: true` |
| Move, park or resize a window | `computer_window` |
| Wait for a window or a text in it | `computer_wait` |
| List windows | `computer_windows` |
| Reach an app that ignores background input (WPF, UWP, WinUI) | `computer_click`, `computer_type`, `computer_key`, `computer_scroll`, `computer_drag` |

Every answer has `ok` and `text`; pictures and clips also come as an image.

## Recipes

**A covered window.** `computer_windows` finds it; `computer_shot {"window": "Editor", "method": "print"}`
takes the picture while other windows stay on top. With `x`, `y`, `width`, `height` you get a small part.

**Movement.** `computer_record {"window": "Game", "frames": 12, "interval": 150, "dir": "C:/tmp/frames"}`,
then look at a few frames; or `computer_video {"window": "Game", "format": "gif"}` for a clip in the chat.

**Waiting.** `computer_wait {"window": "Setup", "text": "Finish", "timeout": 15000}`. The answer says
whether it was found or the time ran out.

**An app that never covers the user's work.** `computer_launch` with `park: true` starts it beside the
screens. It still draws, so `computer_shot` with `method: "print"` shows it. `computer_window` with
`op: "unpark"` brings it back.

## Real mouse and keyboard

They take the focus or the whole screen from the user, so they come last.

- With `window` or `pid` the window comes to the front and coordinates count from its corner.
- Without a target the input goes to the whole screen. Ask the user to leave the computer alone, then
  pass `user_ready: true`.
- Coordinates belong to one picture: pass its `frame_id`. `STALE_FRAME` means the window changed; take a
  new picture.
- "Input sent" says that Windows accepted it. Look at the window to learn what the app did.
- The user stops everything with ESC; the next call then reports `STOPPED`. Ask how to go on.
- For letters outside English use `computer_type` with `unicode: true`.
