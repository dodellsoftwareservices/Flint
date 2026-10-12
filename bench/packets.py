"""Check a benchmark packet against what made 2026-10-11's SkyRing packets land or stall.

A packet is refused here, before it reaches the queue, when it could not have landed:

- acceptance that already passes on the base commit (only repo-wide gates), which models read as
  "nothing to do" and answer with no edit (`reproducible-builds`: four no-change outcomes);
- no `allowed_paths`, so "work only inside allowed_paths" is not enforced;
- a pointer instead of a spec ("Render the task prompt first: ..."), which the one-shot
  implementer cannot follow;
- an owner-only file in scope without a person listing it in `touches_protected`;
- Rust or C++ paths with no `verification_commands`, so the supervisor gates them with the
  Python suite only (the swarm's `deterministic-traces` was accepted that way).

A wave may set `protected_paths` and `verify_required_for` (path prefixes). Returns a list of
problems; empty means the packet may be queued.
"""
import re

GATE_ONLY = re.compile(
    r"^\s*(?:`?(?:python3?\s+)?(?:tools/)?verify\.py|`?(?:python3?\s+-m\s+)?(?:pytest|unittest)|"
    r"`?cargo\s+test|`?(?:python3?\s+)?tools/swarm_sandbox\.py\s+check)",
    re.I)
POINTER = re.compile(r"render the task prompt|swarm_sandbox\.py\s+prompt", re.I)


def _overlap(a, b):
    return a == b or (a.endswith("/") and b.startswith(a)) or (b.endswith("/") and a.startswith(b))


def problems(task, wave=None):
    wave = wave or {}
    out = []
    title = (task.get("title") or "").strip().lower()
    scope = task.get("allowed_paths") or []
    if not scope:
        out.append("allowed_paths is empty: name the files or directories/ the task may change")
    for name in scope:
        if not isinstance(name, str) or any(ch in name for ch in "*?[]\\") or name in (".", ""):
            out.append(f"allowed_paths entry {name!r} must be a file or a directory/ prefix, not a glob")
    criteria = [r for r in (task.get("acceptance") or []) if isinstance(r, str) and r.strip()]
    specific = [r for r in criteria if not GATE_ONLY.match(r) and r.strip().lower() != title]
    if not specific:
        out.append("every acceptance line is a repo-wide gate that already passes: add one that fails "
                   "on the base commit (a named test that does not exist yet, a command that errors today)")
    if POINTER.search(task.get("detail") or ""):
        out.append("detail points at a command to render the task instead of stating it: paste the "
                   "subtask text and name the files")
    cleared = set(task.get("touches_protected") or [])
    hit = sorted(p for p in wave.get("protected_paths", []) if p not in cleared
                 and any(_overlap(p, s) for s in scope))
    if hit:
        out.append("allowed_paths reaches owner-only file(s) " + ", ".join(hit)
                   + "; list them in touches_protected if a person really means it")
    needs = [p for p in wave.get("verify_required_for", []) if any(_overlap(p, s) for s in scope)]
    if needs and not task.get("verification_commands"):
        out.append("scope covers " + ", ".join(needs) + " but verification_commands is empty: give the "
                   "language's own test command (cargo test, the C++ test) so the supervisor runs it")
    if not re.search(r"\b(?:do not|don't|never|must not)\b", task.get("detail") or "", re.I):
        out.append("detail never says what not to change or what to do if a test exposes a defect "
                   "(stop and report); add one sentence")
    return out
