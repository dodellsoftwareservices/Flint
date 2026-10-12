"""Owner-only paths, required scope, and uncommitted-overlap: checks run before a model is paid.

On 2026-10-11 the swarm ran with `allowed_paths: []` on every contract, so "work only inside
allowed_paths" was not enforced: a planner-invented task rewrote tools/verify.py and
verification/contract.json (the gate and contract that accept its own work), and tasks were
written against committed files the owner had already changed in their checkout.
"""
import subprocess
import tempfile
import unittest
from pathlib import Path

from swarm import swarmd  # noqa: F401  (puts swarm/ on sys.path for attempt_runner)
from swarm import task_rules
from swarm.task_queue import JsonlTaskStore, TaskQueue

PROTECTED = ["tools/verify.py", "verification/contract.json", "swarm/tasks.json", "AGENTS.md", "docs/"]


class ProtectedPathTests(unittest.TestCase):
    cfg = {"protected_paths": PROTECTED}

    def gap(self, scope, **task):
        return task_rules.protected_gap({"allowed_paths": scope, **task}, self.cfg)

    def test_a_scope_naming_a_protected_file_is_refused(self):
        self.assertIn("tools/verify.py", self.gap(["tools/verify.py", "tools/tests/"]))

    def test_a_directory_scope_that_contains_a_protected_file_is_refused(self):
        gap = self.gap(["tools/", "verification/"])
        self.assertIn("tools/verify.py", gap)
        self.assertIn("verification/contract.json", gap)

    def test_a_protected_directory_is_refused_by_any_file_inside_it(self):
        self.assertIn("docs/", self.gap(["docs/Charter.md"]))

    def test_a_scope_that_stays_clear_passes(self):
        self.assertEqual(self.gap(["core/src/trace.rs", "core/tests/"]), "")
        self.assertEqual(self.gap(["tools/tests/test_owner_data.py"]), "")

    def test_a_person_can_clear_a_named_file_but_not_its_neighbours(self):
        gap = self.gap(["tools/", "verification/"], touches_protected=["tools/verify.py"])
        self.assertNotIn("tools/verify.py", gap)
        self.assertIn("verification/contract.json", gap)

    def test_nothing_is_protected_unless_configured(self):
        self.assertEqual(task_rules.protected_gap({"allowed_paths": ["tools/verify.py"]}, {}), "")
        self.assertEqual(task_rules.protected_gap({"allowed_paths": ["tools/verify.py"]}, None), "")


class RequiredScopeTests(unittest.TestCase):
    def test_a_task_without_scope_is_refused_only_when_required(self):
        self.assertIn("no allowed_paths", task_rules.scope_required_gap({}, {"require_scope": True}))
        self.assertIn("no allowed_paths", task_rules.scope_required_gap({"allowed_paths": []}, {"require_scope": True}))
        self.assertEqual(task_rules.scope_required_gap({}, {}), "")
        self.assertEqual(task_rules.scope_required_gap({"allowed_paths": ["a.py"]}, {"require_scope": True}), "")


class DirtyOverlapTests(unittest.TestCase):
    cfg = {"dirty_overlap_gate": True}

    def test_overlap_is_found_by_file_and_by_directory(self):
        dirty = ["tools/evidence.py", "core/src/trace.rs"]
        gap = task_rules.dirty_overlap_gap({"allowed_paths": ["tools/evidence.py"]}, self.cfg, dirty)
        self.assertIn("tools/evidence.py", gap)
        self.assertIn("Commit or stash", gap)
        self.assertIn("core/src/trace.rs", task_rules.dirty_overlap_gap({"allowed_paths": ["core/"]}, self.cfg, dirty))

    def test_disjoint_scope_and_disabled_gate_pass(self):
        dirty = ["tools/evidence.py"]
        self.assertEqual(task_rules.dirty_overlap_gap({"allowed_paths": ["plugin/"]}, self.cfg, dirty), "")
        self.assertEqual(task_rules.dirty_overlap_gap({"allowed_paths": ["tools/"]}, {}, dirty), "")
        self.assertEqual(task_rules.dirty_overlap_gap({}, self.cfg, dirty), "")

    def test_a_long_list_is_summarised(self):
        dirty = [f"core/f{i}.rs" for i in range(12)]
        gap = task_rules.dirty_overlap_gap({"allowed_paths": ["core/"]}, self.cfg, dirty)
        self.assertIn("and 4 more", gap)

    def test_owner_changes_against_a_real_checkout(self):
        from swarm.attempt_runner import AttemptRunner
        with tempfile.TemporaryDirectory() as root:
            repo = Path(root)

            def run(*args):
                done = subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True)
                return done.returncode, done.stdout

            run("init", "-q", "-b", "main")
            run("config", "user.email", "t@example.com")
            run("config", "user.name", "T")
            (repo / "a.py").write_text("1\n")
            (repo / "kept.py").write_text("same\n")
            run("add", "-A")
            run("commit", "-q", "-m", "base")
            run("branch", "owner-base")
            (repo / "a.py").write_text("2\n")                      # edited, not in the base
            (repo / "new dir").mkdir()
            (repo / "new dir" / "b.py").write_text("x\n")          # untracked, not in the base
            runner = AttemptRunner.__new__(AttemptRunner)
            runner.d = type("D", (), {"git": staticmethod(lambda a, cwd, check=False: _git(a, cwd))})()
            changes = runner.owner_changes({"repo": str(repo), "base_branch": "main"})
            self.assertEqual(changes, ["a.py", "new dir/b.py"])
            # A base that already holds the owner's work holds nothing back.
            run("add", "-A")
            run("commit", "-q", "-m", "owner work")
            run("branch", "-f", "owner-base")
            run("reset", "-q", "--hard", "HEAD~1")
            (repo / "a.py").write_text("2\n")
            (repo / "new dir").mkdir(exist_ok=True)
            (repo / "new dir" / "b.py").write_text("x\n")
            self.assertEqual(runner.owner_changes({"repo": str(repo), "base_branch": "owner-base"}), [])
            (repo / "new dir" / "b.py").write_text("changed again\n")
            self.assertEqual(runner.owner_changes({"repo": str(repo), "base_branch": "owner-base"}), ["new dir/b.py"])
            # An unreadable base never blocks work.
            self.assertEqual(runner.owner_changes({"repo": str(repo), "base_branch": "nope"}), [])


def _git(args, cwd):
    done = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    return done.returncode, done.stdout.strip()


class QueueTests(unittest.TestCase):
    def queue(self, root):
        return TaskQueue(JsonlTaskStore(Path(root) / "queue.jsonl", Path(root) / "done.jsonl", Path(root) / "queue.lock"))

    def test_only_a_person_can_clear_a_protected_path(self):
        with tempfile.TemporaryDirectory() as root:
            q = self.queue(root)
            with self.assertRaisesRegex(ValueError, "only a person"):
                q.add("Edit the gate", "Change tools/verify.py to add check_x with a test", "feature",
                      origin="plan", allowed_paths=["tools/verify.py"], touches_protected=["tools/verify.py"],
                      acceptance=["tools/tests/test_x.py::test_check_x exists and passes"])
            row = q.add("Edit the gate", "Change tools/verify.py to add check_x with a test", "feature",
                        origin="human", allowed_paths=["tools/verify.py"], touches_protected=["tools/verify.py"],
                        acceptance=["tools/tests/test_x.py::test_check_x exists and passes"])
            self.assertEqual(row["touches_protected"], ["tools/verify.py"])


if __name__ == "__main__":
    unittest.main()
