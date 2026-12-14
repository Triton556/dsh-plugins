---
name: kb-status
description: Report capture, queue and delivery status of the configured knowledge base.
---

# Knowledge status

In the verified vault (C:/Users/Danil/Documents/Codex/personal-knowledge on this installation), run `"node" "SYSTEM/scripts/kb.mjs" status`; it refreshes local STATUS.md. Report last capture, INBOX count, pending turns, known unpushed changes and errors.

Distinguish local capture, Git/API delivery and synchronization to another device. Git behind is only as fresh as its last fetch. In a cloud snapshot use the actual API receipt for delivery, not Git status. Report unknown remote/device state as unknown. A status request does not start sync, curation or a schedule.

Shell examples use POSIX syntax with quoted executable and script paths. PowerShell: prepend `&` to invoke the quoted executable. Prefer the absolute command emitted by the active hook when available.
