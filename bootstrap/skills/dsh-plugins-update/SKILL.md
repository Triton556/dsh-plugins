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
extension and checks everything. "The new version is in place" means the update is done; what
follows is only what is left.

1. Run the command.
2. Do what stands under "Left for you, the agent", such as `plugin_manager` calls. If there is
   nothing, no further look into the files is needed.
3. Tell the user in a few plain sentences what is new, from the top of `__CLONE__/CHANGELOG.md`, and pass
   on what stands under "Left for the user". Usually that is one thing: restart DeepSeek Harness.
   You run inside it, so the user does that when it suits them.

To look again later, use `check` in place of `update`.

| The answer says | What it means |
| --- | --- |
| files were changed on this computer | Nothing was overwritten. Show the user the list and ask |
| this shell runs in the DSH sandbox | Nothing was changed. Run it again with the permission above |
| the newest version could not be fetched | The installed version still works. The line below names the reason, such as no network |
| this clone has its own commits | Someone worked in the clone; ask the user |

Something got worse after an update: `rollback` in place of `update` returns the version
before it. `--dry-run` shows what an update would bring without changing anything.
