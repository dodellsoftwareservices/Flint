"""The task interviewer: a plain-language wish in, a work order the swarm can finish out.

The swarm's free models land a task when it is tiny and checkable (one observable outcome,
named files, acceptance a reviewer can verify by running something) and fall apart on anything
broader. Writing that packet is expert knowledge, and it is where most failures start: the
SkyRing stamina packets could never pass because their scope left out two files that pin a
struct size. This module is the part of the interviewer that needs no model call and no
daemon: the prompt, a tolerant parser for the reply, the checks that turn a draft into a
packet the scope gate will accept, the file-scope pre-flight, and the plain-English preview.
The bridge runs the model and queues the result.
"""
from __future__ import annotations

import json
import re

try:  # package import in tests; top-level import when run from swarm/
    from .workflow import path_allowed, salvaged_object, validate_scope
except ImportError:  # pragma: no cover - script mode
    from workflow import path_allowed, salvaged_object, validate_scope

KINDS = ("feature", "bugfix", "test", "refactor")
MAX_TASKS = 5            # a chain longer than this is a project, not a task
MAX_QUESTIONS = 2        # more than this and the form is doing the model's job
MAX_ACCEPTANCE = 5       # the queue's own limit

DRAFT = """You help someone who may not be a programmer turn a wish into a work order for a swarm \
of small autonomous coding models.

The swarm only succeeds when a task is tiny and checkable: ONE observable outcome, the files it \
touches named, and acceptance criteria that a reviewer can verify by RUNNING something. Broad asks \
("make it better", "clean it up") fail. Split a big wish into at most {max_tasks} small tasks that \
run in order, each leaving the project working.

THE WISH, in the person's own words
{request}
{answers}
THE PROJECT: {name}
Its automatic checks run with: {test_cmd}
{tree}
Use your tools (list_files, read_file, search) to look at the project, so every file name you give \
is real. Do not guess paths.

Reply with ONLY this JSON object, no prose around it:
{{"summary": "one plain sentence saying what you understood, no jargon",
 "questions": [{{"ask": "a plain question", "options": ["optional short answers"]}}],
 "tasks": [{{"title": "imperative, one sentence, the behaviour to achieve",
   "detail": "how to make the change in this project's own terms: files, functions, constraints, and anything that must not change",
   "kind": "feature|bugfix|test|refactor",
   "acceptance": ["a check that can be run, e.g. 'python3 -m unittest passes' or 'running X prints Y'"],
   "allowed_paths": ["path/to/file.py", "dir/"],
   "plain_done": "one sentence, everyday words: how the person will know it worked"}}],
 "notes": ["anything the person should know, in plain words"]}}

Rules:
- Ask a question ONLY when you cannot choose between very different results without the answer \
(at most {max_questions}); then leave tasks empty. Never ask what you can find in the project.
- 1 to {max_acceptance} acceptance criteria per task, each checkable by running code. Include that \
the project's automatic checks pass. If the project has no tests and the change can be tested, \
make adding one part of the task.
- allowed_paths: every file the change must touch, INCLUDING files that merely repeat a value you \
change (a size, a name, a list in a second file). A task that cannot touch a file it needs can \
never pass.
- Never plan to edit or delete existing tests; add new ones.
- Speak plainly in summary, plain_done and notes."""


# ------------------------------------------------------------------ the prompt

def tree_summary(files, limit=70):
    """A compact picture of the project from its tracked file list: what a person would see
    scanning the folders, without making the model spend its first rounds listing them."""
    files = [f for f in files if f and not f.startswith(".")]
    if not files:
        return ""
    top = {}
    for f in files:
        top.setdefault(f.split("/", 1)[0] if "/" in f else ".", []).append(f)
    lines = ["PROJECT FILES (tracked):"]
    shown = 0
    for name in sorted(top, key=lambda n: (n != ".", n)):
        group = top[name]
        if name == ".":
            lines.append("  " + ", ".join(sorted(group)[:25]))
            shown += min(len(group), 25)
        else:
            sample = ", ".join(sorted(g.split("/", 1)[1] for g in group)[:4])
            lines.append(f"  {name}/ ({len(group)} files): {sample}{', …' if len(group) > 4 else ''}")
            shown += 1
        if shown >= limit:
            lines.append("  …")
            break
    return "\n".join(lines) + "\n"


def draft_prompt(request, *, name, test_cmd, files=(), answers=()):
    """The prompt for one drafting turn. `answers` are (question, answer) pairs from earlier
    rounds, so a second round starts from what the person already said."""
    said = ""
    if answers:
        said = "\nWHAT THEY ANSWERED WHEN ASKED\n" + "\n".join(
            f"- {q.strip()} → {a.strip()}" for q, a in answers if str(a).strip()) + "\n"
    return DRAFT.format(request=request.strip(), answers=said, name=name,
                        test_cmd=test_cmd or "(none configured)", tree=tree_summary(list(files)),
                        max_tasks=MAX_TASKS, max_questions=MAX_QUESTIONS,
                        max_acceptance=MAX_ACCEPTANCE)


# ------------------------------------------------------------------ the reply

def parse_draft(text):
    """The draft object in a model reply, normalised, or ValueError.

    Replies arrive bare, in a ```json fence, after a sentence of prose, or cut off mid-way, so
    the reply is searched for the first object that parses and, failing that, repaired by the
    reviewer's own salvage (close what is open at the last clean cut)."""
    text = text or ""
    decoder, found = json.JSONDecoder(), None
    for m in re.finditer(r"\{", text):
        try:
            value, _ = decoder.raw_decode(text, m.start())
        except ValueError:
            continue
        if isinstance(value, dict) and ("tasks" in value or "questions" in value):
            found = value
            break
    if found is None:
        for m in re.finditer(r"\{", text):
            value = salvaged_object(text, m.start(), required="tasks")
            if value is not None:
                found = value
                break
    if found is None:
        raise ValueError("the model's reply held no work order")

    def strings(value, limit=None, width=400):
        value = [value] if isinstance(value, str) else value
        out = [str(v).strip()[:width] for v in (value if isinstance(value, list) else [])
               if isinstance(v, (str, int, float)) and str(v).strip()]
        return out[:limit] if limit else out

    questions = []
    for q in found.get("questions") or []:
        ask = (q.get("ask") if isinstance(q, dict) else q)
        if isinstance(ask, str) and ask.strip():
            options = strings(q.get("options"), 5, 80) if isinstance(q, dict) else []
            questions.append({"ask": ask.strip()[:300], "options": options})
    tasks = []
    for t in found.get("tasks") or []:
        if not isinstance(t, dict) or not str(t.get("title") or "").strip():
            continue
        tasks.append({
            "title": str(t["title"]).strip(),
            "detail": str(t.get("detail") or "").strip(),
            "kind": str(t.get("kind") or "feature").strip().lower(),
            "acceptance": strings(t.get("acceptance"), width=300),
            "allowed_paths": strings(t.get("allowed_paths"), width=200),
            "plain_done": str(t.get("plain_done") or "").strip()[:300]})
    return {"summary": str(found.get("summary") or "").strip()[:400],
            "questions": questions[:MAX_QUESTIONS], "tasks": tasks[:MAX_TASKS],
            "notes": strings(found.get("notes"), 6)}


# ------------------------------------------------------------------ making it a packet

# Words that make a criterion a feeling rather than a check.
VAGUE = re.compile(r"\b(better|nicer|improved?|cleaner?|clean up|feels?|smooth(er)?|polish(ed)?|"
                   r"good|great|intuitive|user[- ]friendly|as needed|etc\.?|robust|properly)\b", re.I)
# Words that make one checkable: something runs, returns, prints, passes, exists, fails.
CONCRETE = re.compile(r"(`[^`]+`|\bpasses?\b|\breturns?\b|\bprints?\b|\bexits?\b|\bexists?\b|"
                      r"\braises?\b|\bfails?\b|\bequals?\b|\bcontains?\b|\bshows?\b|\boutputs?\b|"
                      r"\btest\b|\b\d+\b|[\w./-]+\.\w{1,5}\b|['\"][^'\"]+['\"])", re.I)

DOC_FILE = re.compile(r"(\.md|\.txt|\.rst|\.lock|\.min\.js|\.svg|\.png|\.jpg|package-lock\.json)$", re.I)
TEST_FILE = re.compile(r"(^|/)(tests?|spec|__tests__)/|(^|/)test_[^/]*$|_test\.[a-z]+$|\.(spec|test)\.[a-z]+$")
ASSERTION = re.compile(r"\b(static_assert|assert\w*|expect\w*|should\w*|sizeof|offset_of!?|offsetof|"
                       r"toBe\w*|toEqual|ASSERT_\w+|EXPECT_\w+)\b|==\s*\d")
IDENTIFIER = re.compile(r"\b(?:[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z]{2}[A-Za-z0-9]+)\b")


def is_vague(criterion):
    return bool(VAGUE.search(criterion)) and not CONCRETE.search(criterion)


def clean_paths(paths, exists, is_dir):
    """(kept, problems): the scope with every entry made safe and real.

    A path survives when it names an existing file, an existing directory (written with a
    trailing slash), or a new file in an existing directory. Anything else is dropped with a
    reason, because a scope naming a file that is not there is how an implementer is sent
    looking for something that does not exist."""
    kept, problems = [], []
    for raw in paths:
        p = raw.strip().removeprefix("./")
        if not p:
            continue
        if p.startswith("/") or ".." in p.split("/") or p.split("/")[0] == ".git" or any(c in p for c in "*?[]\\"):
            problems.append(f"dropped {raw!r}: a scope names files inside the project")
            continue
        if is_dir(p.rstrip("/")):
            p = p.rstrip("/") + "/"
        elif not exists(p):
            parent = p.rsplit("/", 1)[0] if "/" in p else ""
            if parent == "" or is_dir(parent):
                problems.append(f"{p} is a new file")
            else:
                problems.append(f"dropped {raw!r}: no such folder")
                continue
        if p not in kept:
            kept.append(p)
    return kept, problems


def finish_task(task, *, test_cmd, exists, is_dir):
    """One drafted task as a packet, and what had to be fixed or still worries us.

    Returns (task, warnings). A packet is always returned; `needs_attention` marks one a
    person should read before it is queued (no scope, no checkable criterion, thin detail)."""
    t = dict(task)
    warnings = []
    t["title"] = re.sub(r"\s+", " ", t["title"]).strip().rstrip(".")[:120]
    if t.get("kind") not in KINDS:
        t["kind"] = "feature"
    paths, problems = clean_paths(t.get("allowed_paths") or [], exists, is_dir)
    warnings += problems
    t["allowed_paths"] = paths
    attention = False
    if not paths:
        warnings.append("couldn't tell which files this changes; name one so the swarm can aim")
        attention = True
    if len(t.get("detail", "")) < 40:
        warnings.append("thin detail: the swarm will have to guess how")
        attention = True
    criteria, vague = [], []
    for c in t.get("acceptance") or []:
        c = c.strip()
        if not c or c in criteria:
            continue
        (vague if is_vague(c) else criteria).append(c)
    if vague:
        warnings.append("left out checks that can't be run: " + "; ".join(f"“{v}”" for v in vague))
    gate = f"The project's checks pass: {test_cmd}" if test_cmd else None
    is_gate = lambda c: bool(test_cmd) and (test_cmd in c or re.search(  # noqa: E731
        r"\b(checks|tests) pass\b|test suite passes", c, re.I))
    if not any(not is_gate(c) for c in criteria):
        # "The tests pass" alone says nothing about what this task was for.
        warnings.append("no check that says what changed: describe what you'd see when it works")
        attention = True
    if gate and not any(is_gate(c) for c in criteria):
        criteria = criteria[:MAX_ACCEPTANCE - 1] + [gate]
    t["acceptance"] = criteria[:MAX_ACCEPTANCE]
    if not test_cmd:
        warnings.append("this project has no automatic checks, so the swarm can't prove anything "
                        "landed; add tests first")
        attention = True
    t["needs_attention"] = attention
    return t, warnings


def mentioned_names(task, limit=8):
    """The code names a task talks about, which are what a second file would repeat."""
    text = " ".join([task.get("title", ""), task.get("detail", "")] + list(task.get("acceptance") or []))
    seen = []
    for m in IDENTIFIER.finditer(text):
        if m.group(0) not in seen:
            seen.append(m.group(0))
    return seen[:limit]


def related_checks(task, grep, max_widen=3):
    """Files outside the task's scope that pin something the task changes.

    `grep(name)` returns (path, line, text) for each tracked line containing `name`. A hit counts
    when the line is an assertion (a size, a count, an expected value) and the file is outside the
    scope. A source or tool file is added to the scope: the packet cannot pass without it. A test
    file is not (existing tests are the owner's to change); it is reported instead.

    Returns (widened, tests): paths added, and (path, line) for tests that also check it."""
    scope = task.get("allowed_paths") or []
    widened, tests, seen = [], [], set()
    if not scope:
        return widened, tests
    for name in mentioned_names(task):
        for path, line, text in grep(name):
            if (path, line) in seen or path_allowed(path, scope) or path in widened:
                continue
            if not ASSERTION.search(text) or DOC_FILE.search(path):
                continue
            seen.add((path, line))
            if TEST_FILE.search(path):
                if len(tests) < 5:
                    tests.append((path, line))
            elif len(widened) < max_widen:
                widened.append(path)
    return widened, tests


def prepare(draft, *, test_cmd, exists, is_dir, grep=None):
    """A parsed draft as queueable packets plus everything the person should hear first.

    Returns {"summary", "questions", "tasks", "notes", "warnings", "widened", "blocked"}.
    `blocked` says why the draft cannot be queued at all (it asked a question instead, or has
    no tasks); otherwise it is "". Tasks chain in order: each waits for the one before."""
    out = {"summary": draft.get("summary", ""), "questions": draft.get("questions", []),
           "notes": list(draft.get("notes") or []), "tasks": [], "warnings": [], "widened": [],
           "blocked": ""}
    if draft.get("questions") and not draft.get("tasks"):
        out["blocked"] = "questions"
        return out
    titles = set()
    for i, raw in enumerate(draft.get("tasks") or []):
        if raw["title"].lower() in titles:
            out["warnings"].append(f"step {i + 1} repeats an earlier title; left out")
            continue
        task, warns = finish_task(raw, test_cmd=test_cmd, exists=exists, is_dir=is_dir)
        titles.add(task["title"].lower())
        if grep is not None:
            wide, tests = related_checks(task, grep)
            if wide:
                task["allowed_paths"] = task["allowed_paths"] + wide
                out["widened"].append({"step": len(out["tasks"]) + 1, "paths": wide})
                warns.append("also allowed " + ", ".join(wide) + ": it repeats a value this change moves, "
                             "so the task could not pass without it")
            for path, line in tests:
                warns.append(f"an existing test ({path}:{line}) checks this too; if the change breaks "
                             "it, that test needs your approval to change")
        try:
            validate_scope(task)
        except ValueError as e:
            warns.append(f"scope problem: {e}")
            task["allowed_paths"] = []
            task["needs_attention"] = True
        task["depends_on_previous"] = bool(out["tasks"])
        out["tasks"].append(task)
        out["warnings"] += [f"step {len(out['tasks'])}: {w}" if len(draft["tasks"]) > 1 else w for w in warns]
    if not out["tasks"]:
        out["blocked"] = "empty"
    return out


# ------------------------------------------------------------------ what the person reads

def preview(prepared, *, test_cmd=None):
    """The work order in everyday words, for the confirmation dialog."""
    lines = []
    if prepared.get("summary"):
        lines += [f"I understood: {prepared['summary']}", ""]
    tasks = prepared.get("tasks") or []
    many = len(tasks) > 1
    for i, t in enumerate(tasks, 1):
        head = f"Step {i} of {len(tasks)}: " if many else ""
        lines.append(f"{head}{t['title']}")
        done = t.get("plain_done") or (t["acceptance"][0] if t.get("acceptance") else "")
        if done:
            lines.append(f"  You'll know it worked: {done}")
        if t.get("allowed_paths"):
            lines.append("  Changes: " + ", ".join(t["allowed_paths"][:6])
                         + (f" (+{len(t['allowed_paths']) - 6} more)" if len(t["allowed_paths"]) > 6 else ""))
        lines.append(f"  Checked by {len(t.get('acceptance') or [])} automatic check"
                     f"{'' if len(t.get('acceptance') or []) == 1 else 's'}"
                     + (f", including `{test_cmd}`" if test_cmd else ""))
        lines.append("")
    if prepared.get("warnings"):
        lines += ["Worth knowing:"] + [f"  • {w}" for w in prepared["warnings"]] + [""]
    if prepared.get("notes"):
        lines += [f"  {n}" for n in prepared["notes"]] + [""]
    if many:
        lines.append("These run in order; each starts only after the one before it lands.")
    return "\n".join(lines).strip()
