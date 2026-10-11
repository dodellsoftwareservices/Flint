"""What happened to a task, and what to do about it, in words a non-programmer can act on.

The harness records outcomes as stages and failure classes (`exploration_exhausted`,
`tests_failed`, `model_pool_exhausted`, "every model is resting"): accurate, and meaningless to
the person who asked for the change. This module turns a task row, plus the little the daemon
knows about the world around it, into a headline, a reason, and a short list of things the
person can click. Nothing here reads files or calls a model, so it is cheap to run on every
status refresh and easy to test.

Actions are identifiers the editor knows how to carry out:
    retry     try the task again now          narrow    describe it again, smaller
    rewrite   edit the task's text            drop      remove it
    allow     let it change named files (paths) and try again
    evidence  show what was recorded          start     start the swarm
    paid      open the paid-budget setting    wait      nothing to do; say so
"""
from __future__ import annotations

import re
import time

try:  # package import in tests; top-level import when run from swarm/
    from .task_rules import first_failing_line
except ImportError:  # pragma: no cover - script mode
    from task_rules import first_failing_line

ACT = {
    "retry": "Try again now", "narrow": "Help me make it smaller", "rewrite": "Rewrite it",
    "drop": "Drop it", "evidence": "See what happened", "start": "Start Flint",
    "paid": "Use the paid budget", "wait": "Nothing to do",
}

PACKET_DEFECT = re.compile(r"packet defect: the failing check is at (.+?), outside allowed_paths", re.S)
STOPPED_ROUNDS = re.compile(r"stopped after \d+ rounds with no edit", re.I)
REVIEW_ISSUE = re.compile(r'"issue":\s*"((?:[^"\\]|\\.)+)"')


def _clock(ts, now):
    """`4:20 PM` for a time today, `tomorrow 9:05 AM`, or `in 12 minutes` when it is close."""
    secs = int(ts - now)
    if secs < 90:
        return f"in {max(secs, 1)} seconds"
    if secs < 3600:
        return f"in about {round(secs / 60)} minutes"
    t = time.localtime(ts)
    day = "" if time.localtime(now).tm_yday == t.tm_yday else (
        "tomorrow " if time.localtime(now + 86400).tm_yday == t.tm_yday else time.strftime("%a ", t))
    return day + time.strftime("%-I:%M %p", t)


def _spent(budget):
    """True when a daily cap exists and none of it is left. No cap means no limit, not zero."""
    return bool(budget and budget.get("cap") and budget.get("remaining") is not None
                and budget["remaining"] <= 0)


def _action(kind, label=None, **extra):
    return {"id": kind, "label": label or ACT[kind], **extra}


def _last_note(task):
    for key in ("note", "harness_note"):
        if task.get(key):
            return str(task[key])
    notes = task.get("notes") or []
    return str(notes[-1]) if notes else ""


def infer_stage(task):
    """The stage of the task's last attempt: recorded by newer queues, read from the note's own
    words for rows written before the queue kept it."""
    if task.get("last_stage"):
        return task["last_stage"]
    note = _last_note(task)
    low = note.lower()
    if PACKET_DEFECT.search(note):
        return "out_of_scope"
    if STOPPED_ROUNDS.search(note):
        return "exploration_exhausted"
    if "baseline" in low and ("fail" in low or "red" in low):
        return "baseline"
    if "provider unavailable" in low or "rate-limited" in low or "provider busy" in low \
            or "quota/window pause" in low or "every model" in low:
        return "deferred"
    if "run stopped" in low or "interrupted" in low:
        return "interrupted"
    if "timed out" in low or "timeout" in low:
        return "agent_timeout"
    if "repair budget" in low or "tests_failed" in low or "failed" in low and "check" in low:
        return "tests_failed"
    if '"verdict"' in low and "request_changes" in low:
        return "rejected"
    if "no implementation changes" in low:
        return "no_change"
    if "removed with nothing in their place" in low:
        return "weakened_tests"
    if "request budget" in low or "request_budget" in low:
        return "request_budget"
    if "model_pool_exhausted" in low or "every implementer" in low:
        return "model_pool_exhausted"
    return None


def _failure(stage, task, note, now):
    """(headline, why, actions) for a task whose last attempt did not land."""
    tries = task.get("attempts", 0)
    again = _action("retry")
    narrow = _action("narrow")
    look = _action("evidence")
    if stage == "out_of_scope":
        m = PACKET_DEFECT.search(note)
        if m:
            files = []
            for part in m.group(1).split(","):
                path = re.sub(r":\d+$", "", part.strip())
                if path and path not in files:
                    files.append(path)
            return ("This needs a file Flint isn't allowed to change",
                    "The change makes a check in " + ", ".join(files) + " fail, and this task wasn't "
                    "given permission to edit that file. Trying again can't fix that.",
                    [_action("allow", "Allow " + ", ".join(files) + " and try again", paths=files),
                     _action("rewrite"), look])
        return ("This was too open-ended to start",
                "Flint needs a task that names what to change and how you'll know it worked.",
                [narrow, _action("rewrite")])
    if stage == "exploration_exhausted":
        return ("The assistant read around but never started writing",
                "It spent its turns looking for where to work and ran out before changing anything. "
                "That usually means the task doesn't say which file or function to change.",
                [narrow, again, look])
    if stage == "no_change":
        return ("It tried, but nothing changed",
                "The model made edits that left the project exactly as it was, or ran out of time "
                "before making any.", [again, narrow, look])
    if stage == "tests_failed":
        first = first_failing_line(note)
        return ("The change it wrote broke the project's checks",
                "It tried to repair the problem and couldn't."
                + (f" The first thing that failed: {first}" if first else "")
                + (f" This was attempt {tries}." if tries else ""),
                [again, narrow, look])
    if stage == "rejected":
        issue = REVIEW_ISSUE.search(note)
        return ("A second model reviewed the change and found a real problem",
                "The reviewer said: " + (issue.group(1).replace('\\"', '"')[:240] if issue
                                          else "the change has a defect it could point to") + ".",
                [again, _action("rewrite"), look])
    if stage == "weakened_tests":
        return ("It tried to remove part of an existing test",
                "Flint never lets a change delete or weaken a test just to make the checks pass. "
                "If the test is really wrong, that needs your say-so.", [narrow, look])
    if stage == "baseline":
        return ("Your project's own checks were already failing",
                "Before touching anything, Flint runs the project's checks. They failed on the "
                "untouched project, so Flint can't tell a good change from a bad one. Fix that first.",
                [look])
    if stage == "conflict":
        return ("Your files changed while Flint was working",
                "Someone changed the same code before Flint's change could land. Trying again "
                "starts from the new version.", [again])
    if stage == "agent_timeout":
        return ("A model took too long",
                "The free models can be slow. Flint will try another one.", [again])
    if stage == "request_budget":
        return ("This task used up its share of free requests",
                "Big tasks burn through the free allowance without landing. Splitting it into smaller "
                "steps usually works.", [narrow, look])
    if stage == "model_pool_exhausted":
        return ("Every free model has already tried this",
                "None of them could finish it. A smaller, more specific task is more likely to land.",
                [narrow, _action("paid"), look])
    if stage in ("review_error", "review_format_error"):
        return ("The reviewer's answer couldn't be read",
                "The change itself may be fine. Flint will ask a different reviewer.", [again])
    if stage == "model_error":
        return ("A model gave an answer Flint couldn't use", "Flint will try a different model.",
                [again])
    if stage == "interrupted":
        return ("Flint was restarted mid-task", "Nothing was lost; it picks up where it left off.",
                [again])
    if stage == "deferred":
        return ("Waiting for a free model",
                "The free models are busy or the day's free requests are used up. Flint tries again by itself.",
                [_action("wait"), _action("paid")])
    return ("It didn't land", "Flint's notes say: " + (note[:200] or "nothing recorded") + ".",
            [again, narrow, look])


def for_task(task, *, now=None, daemon_running=None, titles=None, budget=None):
    """The state of one task in plain words.

    `titles` maps task ids to titles, so a task waiting on another can say which; `budget` is the
    status payload's budget (`remaining`, `resets_local`) so a task held by the day's allowance can
    say when it resumes. Returns {"state", "headline", "why", "actions"}, where state is one of
    running, waiting, blocked, stuck, ready."""
    now = time.time() if now is None else now
    titles = titles or {}
    status = task.get("status")
    note = _last_note(task)
    stage = infer_stage(task)
    if task.get("claimed"):
        return {"state": "running", "headline": "Being worked on right now",
                "why": "A model is writing the change; another will review it before it counts.",
                "actions": []}
    waits = [titles.get(d, "another task") for d in task.get("depends_on") or []]
    if waits:
        return {"state": "blocked", "headline": f"Waiting for “{waits[0]}” to finish first",
                "why": "This step builds on the one before it, so it starts after that one lands."
                       + (" If that one gets stuck, this one waits too." if status == "retry" else ""),
                "actions": [_action("wait")]}
    if task.get("scope_gap") and not stage:
        return {"state": "stuck", "headline": "Flint can't start this yet",
                "why": str(task["scope_gap"]), "actions": [_action("narrow"), _action("rewrite")]}
    if status == "split":
        return {"state": "stuck", "headline": "Flint cut this into smaller pieces",
                "why": "It was too big to finish in one go. The pieces are queued and run on their own.",
                "actions": [_action("evidence"), _action("drop")]}
    if status == "parked" or (task.get("harness_failures", 0) >= 3 and stage not in ("deferred",)):
        head, why, acts = _failure(stage, task, note, now)
        return {"state": "stuck", "headline": head, "why": why,
                "actions": [a for a in acts if a["id"] != "wait"] + [_action("drop")]}
    if status == "retry" or task.get("not_before", 0) > now:
        head, why, acts = _failure(stage, task, note, now)
        wait = task.get("not_before", 0)
        when = f" Flint tries again {_clock(wait, now)}." if wait > now else ""
        return {"state": "waiting", "headline": head, "why": why + when,
                "actions": [a for a in acts if a["id"] != "wait"] or [_action("wait")]}
    if _spent(budget):
        return {"state": "waiting", "headline": "Today's free requests are used up",
                "why": "Flint resumes when they reset" + (f" at {budget['resets_local']}." if budget.get("resets_local") else "."),
                "actions": [_action("paid")]}
    if daemon_running is False:
        return {"state": "ready", "headline": "Ready, but Flint isn't running",
                "why": "Nothing happens until you start it.", "actions": [_action("start")]}
    return {"state": "ready", "headline": "Next in line",
            "why": "Flint takes tasks in order." if not task.get("attempts") else
                   "It will be picked up again soon.", "actions": []}


def overview(status):
    """One line for the top of the queue: is anything happening, and if not, why not.

    `status` is the bridge's status payload. Returns {"state", "headline", "why", "actions"}."""
    queue = status.get("queue") or []
    running = status.get("daemon_running")
    budget = status.get("budget") or {}
    pacing = status.get("pacing") or {}
    if not queue and not running:
        return {"state": "idle", "headline": "Nothing queued", "why": "Describe a change to get started.",
                "actions": []}
    if queue and not running:
        return {"state": "ready", "headline": "Flint isn't running",
                "why": f"{len(queue)} task{'s' if len(queue) != 1 else ''} waiting. Nothing happens until you start it.",
                "actions": [_action("start")]}
    if _spent(budget):
        return {"state": "waiting", "headline": "Today's free requests are used up",
                "why": "Flint resumes when they reset" + (f" at {budget['resets_local']}." if budget.get("resets_local") else "."),
                "actions": [_action("paid")]}
    if pacing.get("allowed_now") is False:
        return {"state": "waiting", "headline": "Flint is pausing for the free-model limits",
                "why": str(pacing.get("reason") or "the free tier asks for a break") + ".",
                "actions": [_action("wait")]}
    if any(t.get("claimed") for t in queue):
        return {"state": "running", "headline": "Working", "why": "A task is being written and checked.",
                "actions": []}
    return {"state": "ready", "headline": "Running, waiting for the next task",
            "why": "Tasks that are waiting to retry start by themselves.", "actions": []}
