# Comments of the user on a page

```
button of the extension ── picker.js in the page ── index.js keeps it ── op "comments"
      ── route /dsh-browser-bridge/comments (plugin/comments.mjs) ── plugin/client.js ── chips at a message box
```

The user presses the button, clicks a place, writes a few words, and finds the comment at the
message box of DSH when they come back. The agent gets the words together with address, tab
and `{role, name, row}`, which it can use as a target as it is, and the path of a picture.

`picture.js` cuts the picture out of `chrome.tabs.captureVisibleTab`. The picker takes it right
after the click, with its outline and without its box, shows it in the card, and the user can
remove it there or later in DSH.

What must stay true:

- **No debugger.** Chrome would show its bar over a page the user only wants to talk about.
- **Only the user writes and sends a comment**: for the agent it is an instruction. A page can
  send events, and with `document.execCommand` it writes into whatever field has the focus,
  also in a closed shadow tree. So events that are not trusted are ignored, and the picker
  sends its own copy of the note, which follows the field only when `beforeinput` announced
  just that. What a page can still do from inside a key press of the user is take words away,
  and the user sees it.
- **The picture shows no more than the words tell**: fields and frames in it are painted over,
  unless the user pointed at that very one. Closed shadow trees count too: login boxes live there.
  DSH gets none of a site that is closed to agents (`withPictures`), also when only a frame that
  was chosen shows such a site; what counts is what stood in the frame at that moment.
- **The paint fits the picture.** Everything is measured before and after it is taken (`scene`). If
  the page moved or a field was filled meanwhile, it is taken once more, then not at all. On a
  page zoomed with two fingers the places are those of the visible part.
- **In doubt it is painted.** `shown` cuts a place down only by what really clips it: not by html
  and body, whose overflow belongs to the window, and not in a direction that is open. Text that
  runs out of an editor, code editors and boxes that look like a select count as fields.
- **Only what lies on top is left unpainted** (`covering`, `hides`): whatever the chosen place stands
  in, a dialog, a menu, a header, if its background is solid and the browser finds it above the
  field at five points. Else the user would see nothing but grey.
- **The box is made transparent for the picture, never hidden**: it keeps the focus, and the first
  letters go into the note. Not for longer than a second or so: a user who sees no card clicks
  again. Within that time one picture is waited for; asking anew each 600 ms never got one from a
  Chrome that needed 700.
- **A picture that Chrome does not give in that time is taken when the comment is saved**, for then
  the card goes away in any case. The words do not depend on it: a page that is closed in this
  moment sends them without a picture.
- **The card draws the picture on a canvas.** As an image many sites would refuse it (`img-src`).
- **Pictures lie beside the list** in `chrome.storage.local`: the list is read every few seconds.
  When the disk takes no picture, it still takes the words.
- **While a note is open, the keyboard belongs to it.** Dialogs with a focus trap pull the focus
  back and menus close when it leaves, so the page does not hear that it left. A modal dialog of
  our own would do the same with less code, but it makes the rest of the page dead, and an agent
  that reads the tab then gets an empty page. So only a page that listened at the window before
  us, and takes the focus back each time, gets one (`write`).
- **While a place is chosen, no press reaches the page.** A press in a frame never comes to our
  window, so transparent plates lie over the frames. One layer over the whole page would keep
  the wheel from the lists of the page.
- **The picker listens only while its box can be used** (`settle`). Otherwise the page looks
  frozen: when the dialog closes in which the box stands, or another one opens over it.
- **No event of the box goes on into the page.** Chat widgets and session recorders would collect
  the letters, and paste handlers would take the text. This is no secret from a page that is out
  for it: its own listeners at the window hear first, and a script can select and read the field
  with the focus. Only a card in a frame of the extension would close that.
- **Words in fields and editors are never taken**, also not from beside the chosen place. Every
  text comes from `wordsIn`.
- **A comment that was reported as added is not lost.** It lies on the disk until DSH says that
  it is at a message box: `GET` hands out what waits, `POST {done}` lets go. Chrome may close,
  the extension may be reloaded. A reload does not take a half written note away either; the
  installer waits for it (`userWrites` in `overview`).
- **One comment has one receiver.** It is a task, and two agents would do it twice. A window
  has a message box for every conversation it shows, so its boxes share one loader, which takes
  the box used last, else the main conversation. Between windows `plugin/comments.mjs` lends a
  comment to the one that asks first.
- **The words of the site are marked as such**, in the block of `dsh-artifact-panes` as well as in
  plain text. They stand in a message of the user, and could otherwise go on in the user's name.
- **The picker makes way for an agent that acts** (`makeWay`). It takes all clicks on its page, so
  a step of an agent was reported as sent and did nothing. Only while something is written the
  agent is refused with `USER_COMMENTING`: a comment is not thrown away.
- **Reading does not disturb the user**, and the box is no part of the page: `withoutBox` makes it
  transparent for a picture, a print style keeps it out of a PDF, and `boxNode` names it for the
  outline.
- **It closes when the user leaves the page**, unless something is written.
- **The chips belong to `dsh-artifact-panes`.** The bridge offers a comment with the window
  event `dsh-annotation-add`; who takes it calls `preventDefault()`. Without that plugin the
  comment becomes plain text in the draft.

With two Chrome profiles open DSH works with one of them. Comments made in the other stay there
until the first is closed. The host tells the extension which one it is, and the picker says so.

A comment is edited in DSH, beside the message box.

Not there yet: places inside frames (the whole frame is chosen).
