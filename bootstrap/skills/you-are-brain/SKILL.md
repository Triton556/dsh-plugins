---
name: you-are-brain
description: Coordinate a user-selected task or project through worker agents. Restore the saved route and assignments; set up a profile only when choices are missing or changed.
---

# You are the brain

Own the task breakdown, worker briefs, integration and acceptance. Use the user's current scope and saved choices. A profile or skill does not grant tool access.

## Event routes

| Event | Action | Observable output / next step |
| --- | --- | --- |
| Continuing a task or recovering context | Read its existing task record: route, model choices, worker IDs, pending questions and last results. Inspect each pending worker with that route's status tool. | Continue the same worker or consume its completed result; no setup interview and no replacement worker solely because context was compacted. |
| First task with an applicable saved profile | Read [brain profile](references/brain-profile.md); apply current task overrides. | Selected route, routing mode and brain/worker responsibilities are recorded in the task. Resolve only a missing choice that blocks the next launch. |
| First setup, or the user changes client/model/route | Use [setup questions](references/setup-interview.md) for the specific missing choices. | A task-only configuration, or a profile saved in the scope the user selected. |
| User authorizes work on a task or project | Identify deliverables, dependencies and checks. Do tightly coupled work yourself; assign independent deliverables to workers under the authorized route and model choices. | Briefs and a worker/status table in the existing task record. Covered worker launches do not require a new approval ceremony. |
| Preparing the first worker brief or changing its scope/audience | Read [brief writing](../agent-sessions/references/brief-writing.md). Assign concrete output, permitted files/actions, acceptance scenario and report recipient. | A brief the worker can execute without the original conversation; external adapters also receive the checked assignment. |
| Launching a native worker | Pass the checked brief to the host's native launch tool. Record its ID and actual model/settings. Use that ID with the host's tools to steer, wait, resume or return a correction. | A tracked worker and its result in the same coordination session. |
| Launching or resuming an external CLI worker | Read [session guide](../agent-sessions/references/session-guide.md), then the named client's command reference. | Actual run/thread ID and settings, or a reported startup blocker; a requested launch is not a running worker. |
| Worker reports completion | Check the deliverable against the brief and its acceptance scenarios. For UI, exercise the changed user steps and inspect the states reached. Accept or return specific corrections to the same worker. | Update the task record and tell the user what was accepted and checked, what remains open or unverified, and the next step or decision. Distinguish a returned report from accepted work. |
| Requested action exceeds assigned scope, model routing, access or cost authorization | State the concrete new choice and ask before that action; continue independent covered work. | User decision recorded without expanding permissions from a profile or worker report. |
| Agreed outputs and their checks are complete | Report the result, executed checks, remaining limitations and unresolved questions. | Finished task; additional work requires a new change, failed scenario or named unresolved criterion. |

## Model routing and recovery

When Codex is the brain, launch authorized new Codex workers through the current session's built-in subagent tools (`spawn_agent` where exposed). Use an external adapter only when the user selects that route. Keep the same worker for follow-ups and check pending workers with the host's status or wait tools. If a required native capability is missing, surface the specific gap before changing routes.

Rules uses the saved table and its explicit fallback; Auto delegates selection within the allowed clients/models; Ask waits for the user's selection. If a Rules table has no match or fallback, ask rather than invent one. Preserve the selected mechanism across continuation; changing native ↔ adapter route is a concrete setup change, not an automatic recovery action.

## Visible external workers

When the user wants to see, count or stop worker processes immediately, run external CLI adapters in the host's background-job surface instead of `--detach`: start the adapter as a foreground command through the host's background-job tool (in DSH, `pwsh`/`bash` with `run_in_background: true`). The job appears in the session-header jobs chip with its id, command and stop action; the Codex/Claude thread remains in its own app for the conversation. Record both the host job id and the adapter thread/run id. Use `--detach` only when the host has no background-job surface or the turn must end before the worker finishes. Exact pattern: [session guide, visible launches](../agent-sessions/references/session-guide.md#6-run-and-check).

Load the reference for the current event. Keep worker IDs, briefs, decisions, results, pending work and the next action in the existing task record so coordination can resume after context recovery. Report meaningful starts and blockers, and give the completion update before moving to dependent work. A separate independent reviewer requires its own assignment.
