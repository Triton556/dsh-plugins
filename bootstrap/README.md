# Install and update

For Windows and macOS. Needs DeepSeek Harness, Google Chrome, Git and Node 20 or newer.

## Install

Say to a DSH agent on the new computer:

> Clone https://github.com/Triton556/dsh-plugins into my Documents folder and install it as
> bootstrap/INSTALL.md describes.

The agent does everything except two things that belong to you:

1. In `chrome://extensions` switch on **Developer mode**, press **Load unpacked** and choose
   the folder `dsh-browser-bridge/extension` in the clone. Once per computer.
2. Restart DeepSeek Harness.

Keep the clone where it is: DSH and Chrome use the files from it.

## Update

Say to any DSH agent: **"update the plugins from the repository"**. It gets the newest version,
applies it, reloads the browser extension, checks the result and tells you what is new.
Restart DSH when it asks for that. "Go back to the previous plugin version" undoes it.

Files you changed in the clone are never overwritten; the update stops and shows them.

By hand it is one command: `node bootstrap/dsh-plugins.mjs update`.

## What you get

| | Windows | macOS |
| --- | --- | --- |
| Browser bridge: agents work in your Chrome | yes | yes |
| Comments on web pages, with a picture | yes | yes |
| Artifact panel beside the chat | yes | yes, annotations in the panel come without a picture |
| Computer use complements | yes | no: the built-in computer use of DSH does the work |
| Claude-style skin | yes | yes |

Agents drive Chrome with one tool, `browser_run`. The separate tools of version 2.0 are still there: the
switch **Separate browser tools** on the page of the plugin in DSH.

What changed in each version: [CHANGELOG.md](../CHANGELOG.md).

Say what you do not want, such as the skin, and the agent leaves it out until you ask for it.

Accounts, keys, models, your own `AGENTS.md`, skills and chats stay as they are.

`personal-layer.ps1` and `personal-skills/` carry the owner's own instructions and settings to
another Windows PC of theirs. They are not part of a normal installation.
