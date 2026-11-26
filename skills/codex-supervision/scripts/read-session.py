#!/usr/bin/env python3
"""Последние сообщения Codex и статус хода.

Usage: read-session.py [rollout.jsonl] [N]
Без пути берёт самый свежий rollout из ~/.codex/sessions.
"""
import glob, json, os, sys

path = sys.argv[1] if len(sys.argv) > 1 else max(
    glob.glob(os.path.expanduser("~/.codex/sessions/**/*.jsonl"), recursive=True),
    key=os.path.getmtime,
)
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 5

msgs, last_user, started, completed = [], None, 0, 0
for line in open(path, encoding="utf-8"):
    try:
        o = json.loads(line)
    except Exception:
        continue
    p = o.get("payload") or {}
    if o.get("type") == "response_item" and p.get("type") == "message":
        text = "".join(c.get("text", "") for c in p.get("content", []) if isinstance(c, dict))
        if not text.strip():
            continue
        if p.get("role") == "assistant":
            msgs.append((o.get("timestamp"), text))
        elif p.get("role") == "user":
            last_user = (o.get("timestamp"), text)
    elif o.get("type") == "event_msg" and p.get("type") == "task_started":
        started += 1
    elif o.get("type") == "event_msg" and p.get("type") == "task_complete":
        completed += 1

print(f"file: {path}")
print(f"lines: {sum(1 for _ in open(path, encoding='utf-8'))}  turns: {started}  complete: {completed}")
if last_user:
    print(f"\nlast user {last_user[0]}:\n{last_user[1][:400]}")
for ts, text in msgs[-limit:]:
    print(f"\nassistant {ts}:\n{text[:600]}")
if started > completed:
    print("\nstatus: RUNNING (ждём task_complete)")
else:
    print("\nstatus: IDLE (можно писать)")
