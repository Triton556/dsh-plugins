---
name: computer-use-complements
description: "Windows only: what the built-in cua_run_code does not do - pictures of covered windows, OCR, video and frame recording, clipboard, starting an app off-screen, moving and parking windows, and waiting for a window."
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
| Reach an app that ignores background input | `cua_run_code` with `useSystemInput: true` |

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

## Clicks and keys

These tools send none. Everything goes through `cua_run_code`:

- Start in the background: `invoke` and `setValue` on an element of the accessibility tree.
- No effect? `useSystemInput: true` uses the real mouse or keyboard. DSH asks the user at the first
  such call of a chat. After a yes it does not ask again: ask in the chat before you take over once more.
- On Windows `typeText`, `paste` and `scroll` always use the real input, without that question.
- A subagent never gets the real input, and the user can switch it off: then the option is missing.
- Refused, or nobody answered: tell the user what is left to do and go on with the rest.
- `PERMISSION_DENIED` means that the app runs with higher rights. Ask the user to do that step.
- Never send clicks or keys from a shell script instead: nobody was asked, and nobody can stop it.
