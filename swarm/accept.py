"""Reviewing what the swarm landed, and taking it into your own project, without knowing git.

Accepted work waits on `swarm/trunk` until a person merges it into their main branch, and the
only tools for that were `git log` and a diff. This module is what a person sees and does
instead: a card per change in everyday words (what it does, how it was checked, how much it
touches), a safe Accept that merges into the checkout they are actually working in, an Undo that
takes it back, and a Try-it copy to look at before deciding.

Every merge here is made in the person's own checkout, as the person: their git identity and
hooks, not the swarm's. So each operation first makes sure it cannot hurt: right branch, nothing
they have not saved in the files it would touch, and a merge that is known to apply cleanly.
Whatever goes wrong, the checkout is left exactly as it was found.
"""
from __future__ import annotations

import json
import subprocess
import time

STATUS_WORDS = {"A": "added", "M": "changed", "D": "removed", "R": "renamed", "C": "copied", "T": "changed"}
MAX_FILES = 8


def git(args, cwd, timeout=120):
    """(rc, output) of one git command in the person's own environment."""
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=timeout)
    # Trailing whitespace only: `git status --porcelain` starts its first line with a space that
    # is part of the status code, and stripping it shifted that line's filename by one letter.
    return r.returncode, (r.stdout + (r.stderr if r.returncode else "")).rstrip()


def current_branch(repo):
    rc, out = git(["rev-parse", "--abbrev-ref", "HEAD"], repo)
    return out if rc == 0 else None


def dirty_files(repo):
    """Tracked files with changes nobody has committed (untracked files cannot clash with a merge
    of tracked ones, so a person's notes and scratch files never stop an Accept)."""
    rc, out = git(["status", "--porcelain", "--untracked-files=no"], repo)
    return [line[3:].split(" -> ")[-1] for line in out.splitlines() if len(line) > 3] if rc == 0 else []


def changes_of(repo, sha):
    """[(status word, path, added, deleted)] for one commit, as a person would describe them."""
    rc, names = git(["show", "--format=", "--name-status", "-M", sha], repo)
    rc2, nums = git(["show", "--format=", "--numstat", "-M", sha], repo)
    if rc != 0:
        return []
    counts = {}
    for line in nums.splitlines() if rc2 == 0 else []:
        a, d, *path = line.split("\t")
        counts[path[-1]] = (int(a) if a.isdigit() else 0, int(d) if d.isdigit() else 0)
    rows = []
    for line in names.splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        path = parts[-1]
        added, deleted = counts.get(path, (0, 0))
        rows.append((STATUS_WORDS.get(parts[0][0], "changed"), path, added, deleted))
    return rows


def unmerged(repo, base, trunk):
    """The swarm's commits on `trunk` that `base` does not have yet, oldest first."""
    rc, out = git(["rev-list", "--no-merges", "--reverse", f"{base}..{trunk}"], repo)
    return out.split() if rc == 0 and out else []


def would_conflict(repo, base, sha):
    """True/False when git can tell, None when it cannot (an older git)."""
    rc, out = git(["merge-tree", "--write-tree", "--no-messages", base, sha], repo)
    if rc == 0:
        return False
    return True if rc == 1 else None


def how_checked(card):
    bits = ["it passed the project's checks"]
    if card.get("reviewer"):
        bits.append("a second model reviewed it and approved")
    return "Before it landed, " + " and ".join(bits) + "."


def size_phrase(changes):
    if not changes:
        return ""
    files = len(changes)
    added, deleted = sum(c[2] for c in changes), sum(c[3] for c in changes)
    return (f"{files} file{'' if files == 1 else 's'}, {added} line{'' if added == 1 else 's'} added"
            + (f" and {deleted} removed" if deleted else ""))


def build_cards(commits, *, repo, base, trunk, done, journal, load_changes=changes_of,
                conflict=would_conflict):
    """Review cards for the swarm's landed commits, newest first.

    `commits` are the reporting layer's rows (sha, subject, task, model, reviewer, reward);
    `done` and `journal` supply the task's own words and the judge's one-line assessment."""
    pending = unmerged(repo, base, trunk)
    order = {sha: i + 1 for i, sha in enumerate(pending)}
    tasks = {t["id"]: t for t in done}
    why = {}
    for j in journal:
        if j.get("event") == "reward" and (j.get("scores") or {}).get("why"):
            why[j.get("id")] = j["scores"]["why"]
    cards = []
    newest_ready = next((c["sha"] for c in commits if c["sha"] in order), None)
    for c in commits:
        task = tasks.get(c.get("task"), {})
        changes = load_changes(repo, c["sha"])
        ready = c["sha"] in order
        card = {**c, "title": task.get("title") or c["subject"],
                "does": why.get(c.get("task")) or (task.get("acceptance") or [""])[0] or c["subject"],
                "accepted": not ready, "includes": order.get(c["sha"], 0),
                "files": [{"how": h, "path": p, "added": a, "deleted": d} for h, p, a, d in changes[:MAX_FILES]],
                "more_files": max(0, len(changes) - MAX_FILES), "size": size_phrase(changes),
                # Only the newest unaccepted change is tested whole; older ones are tested as they are asked.
                "conflict": conflict(repo, base, c["sha"]) if ready and c["sha"] == newest_ready else None}
        card["checked"] = how_checked(card)
        cards.append(card)
    return cards


# ------------------------------------------------------------------ accepting

def refusal(reason, **extra):
    return {"ok": False, "reason": reason, **extra}


def accept(repo, base, trunk, sha, *, log_path, task_title=""):
    """Merge `sha` (and the swarm commits before it) into `base`, in the checkout at `repo`.

    Returns {"ok": True, "before", "after", "commits", "files"} or a refusal whose "reason" is
    one of not_ours, wrong_branch, unsaved, conflict, failed, nothing_to_accept, with plain
    detail alongside. A refusal changes nothing."""
    rc, _ = git(["merge-base", "--is-ancestor", sha, trunk], repo)
    if rc != 0:
        return refusal("not_ours", detail="That change isn't one Flint landed.")
    here = current_branch(repo)
    if here != base:
        return refusal("wrong_branch", branch=here, base=base,
                       detail=f"You're on “{here}”. Switch to “{base}” first, so the change goes into the right place.")
    pending = unmerged(repo, base, sha)
    if not pending:
        return refusal("nothing_to_accept", detail="That change is already part of your project.")
    rc, out = git(["diff", "--name-only", f"{base}...{sha}"], repo)
    touched = set(out.splitlines()) if rc == 0 else set()
    clash = sorted(touched & set(dirty_files(repo)))
    if clash:
        return refusal("unsaved", files=clash,
                       detail="You have changes you haven't committed in " + ", ".join(clash[:4])
                              + (" and more" if len(clash) > 4 else "") + ". Commit or set them aside, then try again.")
    if would_conflict(repo, base, sha):
        return refusal("conflict", detail="This change overlaps with work already in your project in a way "
                       "Flint can't combine on its own. Your project was left as it was.")
    _, before = git(["rev-parse", "HEAD"], repo)
    title = task_title or "Flint changes"
    rc, out = git(["merge", "--no-ff", "-m", f"Accept Flint changes: {title}", sha], repo)
    if rc != 0:
        git(["merge", "--abort"], repo)
        return refusal("failed", detail="The merge didn't go through, so nothing was changed. " + out[-300:])
    _, after = git(["rev-parse", "HEAD"], repo)
    record = {"at": time.time(), "sha": sha, "before": before, "after": after, "branch": base,
              "title": title, "commits": len(pending), "undone": False}
    with open(log_path, "a") as f:
        f.write(json.dumps(record) + "\n")
    return {"ok": True, "before": before, "after": after, "commits": len(pending),
            "files": sorted(touched)[:20]}


def last_accept(log_path):
    """The most recent Accept that has not been undone, or None."""
    try:
        rows = [json.loads(l) for l in open(log_path).read().splitlines() if l.strip()]
    except OSError:
        return None
    live = [r for r in rows if not r.get("undone")]
    undone = {r["after"] for r in rows if r.get("undone")}
    live = [r for r in live if r["after"] not in undone]
    return live[-1] if live else None


def undo(repo, log_path):
    """Take back the last Accept. Returns {"ok": True, "how"} or a refusal.

    If nothing has been committed since, the project simply goes back to how it was. If the person
    has committed since, the merge is reverted with a new commit instead, so their work is kept.
    A refusal changes nothing."""
    rec = last_accept(log_path)
    if rec is None:
        return refusal("nothing_to_undo", detail="There's no accepted change to take back.")
    if current_branch(repo) != rec["branch"]:
        return refusal("wrong_branch", detail=f"Switch back to “{rec['branch']}” to undo that.")
    if dirty_files(repo):
        return refusal("unsaved", files=dirty_files(repo),
                       detail="You have changes you haven't committed. Commit or set them aside first.")
    _, head = git(["rev-parse", "HEAD"], repo)
    if head == rec["after"]:
        rc, out = git(["reset", "--hard", rec["before"]], repo)
        how = "went back to how it was"
    else:
        rc, out = git(["revert", "-m", "1", "--no-edit", rec["after"]], repo)
        if rc != 0:
            git(["revert", "--abort"], repo)
        how = "removed it with a new commit, keeping your later work"
    if rc != 0:
        return refusal("failed", detail="That couldn't be undone cleanly, so nothing was changed. " + out[-300:])
    with open(log_path, "a") as f:
        f.write(json.dumps({**rec, "undone": True, "undone_at": time.time()}) + "\n")
    return {"ok": True, "how": how, "title": rec.get("title")}


# ------------------------------------------------------------------ trying it

def try_copy(repo, sha, dest):
    """A separate checkout of `sha` at `dest`, to look at and run without touching the project.

    Returns {"ok": True, "path"} or a refusal. Older copies are the caller's to prune."""
    rc, out = git(["worktree", "add", "--detach", str(dest), sha], repo)
    if rc != 0:
        return refusal("failed", detail=out[-300:])
    return {"ok": True, "path": str(dest)}


def prune_copies(repo, parent, keep=3):
    """Remove all but the newest `keep` try-it copies under `parent`."""
    from pathlib import Path
    root = Path(parent)
    if not root.is_dir():
        return 0
    copies = sorted((p for p in root.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime, reverse=True)
    gone = 0
    for p in copies[keep:]:
        rc, _ = git(["worktree", "remove", "--force", str(p)], repo)
        gone += rc == 0
    git(["worktree", "prune"], repo)
    return gone
