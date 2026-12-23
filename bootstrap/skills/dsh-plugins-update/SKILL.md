---
name: dsh-plugins-update
description: "Update the user's DSH plugins (browser bridge, artifact panel, computer use) from their GitHub repository, check them, or go back to the previous version. For requests like: update the plugins, update DSH from the repository, обнови плагины, обнови DSH из репозитория."
---

# Update the plugins from the repository

The clone on this computer is `__CLONE__`. One command does the whole update:

```
node "__CLONE__/bootstrap/dsh-plugins.mjs" update
```

Run it outside the sandbox: it starts git, writes to the clone and talks to Chrome. Add to the
shell call `sandbox_permissions: "danger-full-access"` and a justification such as "The user asked
to update the DSH plugins". DSH asks the user once. In a session with full access already, leave
both out.

It gets the newest version from GitHub, refreshes what Chrome needs, reloads the browser
extension and checks everything. It ends with `Ready.` or with a numbered list `Left to do`.

1. Run the command.
2. Do the steps marked "(the agent)" yourself, such as `plugin_manager` calls.
3. Run `check` in place of `update`.
4. Tell the user what is new, in a few plain sentences from the list of changes, and which
   steps are left for them. Usually that is one: restart DeepSeek Harness. You run inside it,
   so the user does that when it suits them.

| The answer says | What it means |
| --- | --- |
| files were changed on this computer | Nothing was overwritten. Show the user the list and ask what to do with it |
| this shell runs in the DSH sandbox | Nothing was changed. Run it again with the permission above |
| GitHub could not be reached | The installed version still works; try later |
| commits that GitHub does not have | Someone worked in the clone; ask the user |

Something got worse after an update: `rollback` in place of `update` returns the version
before it. `--dry-run` shows what an update would bring without changing anything.
