# Background artifact commands: long-poll channel

Status: implemented 2026-12-14.

## Problem

The client kept a 300 ms poll timer and a 1.5 s heartbeat timer. The host counted
the renderer as live only while the heartbeat was at most 6 s old. When the DSH
window was hidden or occluded, Chromium throttled those timers, the heartbeat
stalled, `live` became false, and a deferrable `artifact_open` waited in the queue
until the window returned to the foreground.

## Chosen transport

Keep the existing authenticated `POST /artifact-panes/tools-v1/channel` route and
add `op: "wait"`. The client now runs a loop that issues this long-poll while it
is idle. The host holds the request for up to 20 s, answers immediately when a
command becomes available, and treats an open wait as liveness. The open request
is a network operation, not a timer, so it keeps working in a hidden or minimized
renderer. The Desktop `dsh-app://` proxy forwards `response.body` as a stream, and
the host WebServer accepts long-lived POST handlers, so the same transport works
in Desktop and in a browser.

Alternatives considered:

- disable `backgroundThrottling` in DSH Desktop: not owned by this repository and
  would affect every plugin;
- WebSocket or SSE: a new route/auth path and a second streaming protocol for the
  same command delivery; long-poll reuses the existing capability, origin/host
  checks, request parser, and result envelope.

## Contract

- `CommandBroker.wait(auth, instance, signal)` first delivers an already queued
  command immediately. Otherwise it registers one waiter for the session. A
  `submit` or `enqueue` wakes that waiter and delivers through the existing
  one-command-in-flight rule.
- `live(sessionId)` is true when a wait is open, the legacy heartbeat is fresh, or
  a command for that instance is delivered/started. `bye` and request abort clear
  the waiter; an abort also releases the instance so a new renderer can take over.
- A wait that times out returns `null`; the client immediately issues another
  wait. Its only client-side timers are the error backoff and the command
  deadline while executing a command.
- The queue semantics, receipts, deadlines, at-most-once behavior, and deferred
  TTL do not change. `poll` and `heartbeat` remain supported for compatibility
  and tests.

## Failure cases

- Hidden or minimized but mounted renderer: the open wait remains live and a new
  command is delivered without waiting for a foreground window.
- Actually unmounted session (another chat is selected): no client runtime, so
  the existing queue remains the answer for durable open/close commands.
- Renderer crash or page reload: the open request closes, the waiter is removed,
  and undelivered commands stay queued for a new instance.
- Network error: the client reports the error, re-reads bootstrap when needed,
  and retries after a short delay.
- Host shutdown or active command: the wait timeout or receipt rules still bound
  the work; no command is replayed after an unknown effect.

## Verification

- `test/push.test.mjs`: a wait is live past the heartbeat window and receives an
  enqueued command; timeout and abort behavior; the real HTTP handler delivers a
  command over long-poll; the client loop sends `wait` and receipts without
  `poll`/`heartbeat`.
- Existing `artifact-panes/test/` suites remain green.
- Live check: hide/minimize the DSH window, call `artifact_open` with
  `placement: "new"`, and confirm the request is applied and the tab exists when
  the window is restored.
