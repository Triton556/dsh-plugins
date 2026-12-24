# Comments of the user on a page

```
button of the extension ── picker.js in the page ── index.js keeps it ── op "comments"
      ── route /dsh-browser-bridge/comments ── plugin/client.js ── chips at the message box
```

The user presses the button, clicks a place, writes a few words, and finds the comment at the
message box of DSH when they come back. The agent gets the words together with address, tab
and `{role, name, row}`, which it can use as a target as it is.

What must stay true:

- **No debugger.** Chrome would show its bar over a page the user only wants to talk about.
- **The page sees nothing.** The picker lives in a closed shadow tree in the world of the
  extension, and swallows clicks and keys while it is open. Values of fields are never taken.
- **The picker makes way for an agent** (`makeWay`, called before every step). It takes all
  clicks on its page, so a step of an agent was reported as sent and did nothing. Only while
  something is written the agent is refused with `USER_COMMENTING`: a comment is not thrown away.
- **It closes when the user leaves the page**, unless something is written.
- **A comment leaves the extension only after DSH has it.** `GET` shows what waits, `POST
  {done}` lets go. Between the two DSH may be closed, or show no message box.
- **The chips belong to `dsh-artifact-panes`.** The bridge offers a comment with the window
  event `dsh-annotation-add`; who takes it calls `preventDefault()`. Without that plugin the
  comment becomes plain text in the draft.

Not there yet: a picture of the place, places inside frames (the whole frame is chosen), and
editing a comment after it was added.
