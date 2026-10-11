"""Taking what the swarm landed into your own project, safely, in plain terms.

Real git, in a temporary repository: the swarm's commits sit on swarm/trunk with the trailers the
daemon writes, and the person's checkout is a normal one on main. What each test pins is what the
person is protected from: the wrong branch, work they have not committed, a merge that clashes,
and an Accept they regret.
"""
import json
import os
import subprocess

from swarm import accept
from tests.bridgekit import BridgeCase, git


class AcceptCase(BridgeCase):
    def setUp(self):
        super().setUp()
        self.run_bridge("queue-clear", "--repo", str(self.repo))      # selects this repo's state
        git(self.repo, "branch", "swarm/trunk", "main")
        self.shas = {}
        self.land("t1", "Say hello with a name", "app.py",
                  "def greet(name=None):\n    return 'hi' if name is None else f'hello {name}'\n",
                  why="Greeting people by name now works, and the old greeting still does.")
        self.land("t2", "Add a farewell", "bye.py", "def bye():\n    return 'bye'\n")

    def land(self, task, title, path, text, why=None):
        """A commit on swarm/trunk exactly as the daemon writes one, with its task and journal rows."""
        wt = self.root / f"wt-{task}"
        git(self.repo, "worktree", "add", "-q", str(wt), "swarm/trunk")
        (wt / path).write_text(text)
        git(wt, "add", "-A")
        git(wt, "-c", "user.name=flint swarm", "-c", "user.email=swarm@flint.invalid", "commit", "-qm",
            f"swarm: {title}\n\nSwarm-Task: {task}\nSwarm-Implementer: nemo:free\nSwarm-Reviewer: laguna:free")
        self.shas[task] = git(wt, "rev-parse", "HEAD")
        git(self.repo, "worktree", "remove", "--force", str(wt))
        state = self.state()
        with open(state / "done.jsonl", "a") as f:
            f.write(json.dumps({"id": task, "title": title, "status": "done",
                                "acceptance": [f"{title} works"]}) + "\n")
        if why:
            with open(state / "journal.jsonl", "a") as f:
                f.write(json.dumps({"event": "reward", "id": task, "stage": "accepted", "t": 1,
                                    "scores": {"impact": 7, "why": why}}) + "\n")

    def state(self):
        from swarm import bridge
        return bridge.app().state_dir

    def review(self):
        rc, out = self.run_bridge("review", "--repo", str(self.repo))
        self.assertEqual(rc, 0, out)
        return out[-1]

    def accept(self, task="t2"):
        return self.run_bridge("accept", "--repo", str(self.repo), "--sha", self.shas[task])

    def head(self):
        return git(self.repo, "rev-parse", "HEAD")


class CardTests(AcceptCase):
    def test_each_change_reads_as_a_card_in_everyday_words(self):
        out = self.review()
        newest, older = out["commits"]
        self.assertEqual((newest["title"], older["title"]), ("Add a farewell", "Say hello with a name"))
        self.assertEqual(older["does"], "Greeting people by name now works, and the old greeting still does.")
        self.assertEqual(newest["does"], "Add a farewell works")            # no judge note: its own check
        self.assertEqual(older["size"], "1 file, 2 lines added and 2 removed")
        self.assertEqual(older["files"], [{"how": "changed", "path": "app.py", "added": 2, "deleted": 2}])
        self.assertEqual(newest["files"][0]["how"], "added")
        self.assertIn("a second model reviewed it and approved", older["checked"])
        self.assertEqual([c["accepted"] for c in out["commits"]], [False, False])
        self.assertEqual([c["includes"] for c in out["commits"]], [2, 1])   # accepting t2 brings t1 along
        self.assertEqual((out["ready"], out["base"], out["branch"], out["undo"]), (2, "main", "main", None))
        self.assertIs(newest["conflict"], False)

    def test_cards_never_mention_the_machinery(self):
        text = json.dumps([[c["title"], c["does"], c["checked"], c["size"]] for c in self.review()["commits"]])
        self.assertNotRegex(text, r"trunk|worktree|harness|Swarm-Task")


class AcceptTests(AcceptCase):
    def test_accepting_merges_everything_up_to_that_change_as_the_person(self):
        before = self.head()
        rc, out = self.accept("t2")
        self.assertEqual((rc, out[-1]["ok"], out[-1]["commits"]), (0, True, 2))
        self.assertEqual(out[-1]["before"], before)
        self.assertEqual(git(self.repo, "log", "-1", "--format=%an <%ae>|%s"),
                         "T <t@e.invalid>|Accept Flint changes: Add a farewell")
        self.assertTrue((self.repo / "bye.py").exists())
        self.assertIn("hello", (self.repo / "app.py").read_text())
        cards = self.review()
        self.assertEqual([c["accepted"] for c in cards["commits"]], [True, True])
        self.assertEqual(cards["undo"]["title"], "Add a farewell")
        self.assertEqual(self.accept("t2")[1][-1]["reason"], "nothing_to_accept")

    def test_the_older_change_alone_leaves_the_newer_one_waiting(self):
        self.assertEqual(self.accept("t1")[1][-1]["commits"], 1)
        self.assertEqual([c["accepted"] for c in self.review()["commits"]], [False, True])
        self.assertFalse((self.repo / "bye.py").exists())

    def test_the_wrong_branch_is_refused_and_nothing_moves(self):
        git(self.repo, "checkout", "-q", "-b", "my-experiment")
        head = self.head()
        rc, out = self.accept()
        self.assertEqual((rc, out[-1]["reason"], out[-1]["branch"]), (2, "wrong_branch", "my-experiment"))
        self.assertIn("Switch to “main”", out[-1]["detail"])
        self.assertEqual(self.head(), head)

    def test_work_you_have_not_committed_in_those_files_is_protected(self):
        (self.repo / "app.py").write_text("# my half-finished edit\n")
        head = self.head()
        rc, out = self.accept("t1")
        self.assertEqual((rc, out[-1]["reason"], out[-1]["files"]), (2, "unsaved", ["app.py"]))
        self.assertIn("haven't committed in app.py", out[-1]["detail"])
        self.assertEqual((self.head(), (self.repo / "app.py").read_text()), (head, "# my half-finished edit\n"))

    def test_notes_and_unrelated_edits_do_not_get_in_the_way(self):
        (self.repo / "notes.txt").write_text("untracked scratch")
        (self.repo / "tests" / "test_app.py").write_text("# unrelated edit\n")
        self.assertTrue(self.accept("t2")[1][-1]["ok"])
        self.assertEqual((self.repo / "tests" / "test_app.py").read_text(), "# unrelated edit\n")
        self.assertTrue((self.repo / "notes.txt").exists())

    def test_a_clash_with_your_own_work_is_refused_and_leaves_no_merge_behind(self):
        (self.repo / "app.py").write_text("def greet():\n    return 'yo'\n")
        git(self.repo, "commit", "-qam", "my own change to greet")
        head = self.head()
        rc, out = self.accept("t1")
        self.assertEqual((rc, out[-1]["reason"]), (2, "conflict"))
        self.assertIn("Your project was left as it was", out[-1]["detail"])
        self.assertEqual(self.head(), head)
        self.assertFalse((self.repo / ".git" / "MERGE_HEAD").exists())
        self.assertIs(self.review()["commits"][0]["conflict"], True)

    def test_only_what_flint_landed_can_be_accepted(self):
        git(self.repo, "checkout", "-q", "-b", "other")
        (self.repo / "x.py").write_text("x")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "not the swarm's")
        stray = self.head()
        git(self.repo, "checkout", "-q", "main")
        rc, out = self.run_bridge("accept", "--repo", str(self.repo), "--sha", stray)
        self.assertEqual((rc, out[-1]["reason"]), (2, "not_ours"))


class UndoTests(AcceptCase):
    def undo(self):
        return self.run_bridge("accept-undo", "--repo", str(self.repo))

    def test_undo_puts_the_project_back_exactly_as_it_was(self):
        before = self.head()
        self.accept("t2")
        rc, out = self.undo()
        self.assertEqual((rc, out[-1]["ok"], out[-1]["title"]), (0, True, "Add a farewell"))
        self.assertIn("went back to how it was", out[-1]["how"])
        self.assertEqual(self.head(), before)
        self.assertFalse((self.repo / "bye.py").exists())
        cards = self.review()
        self.assertEqual((cards["ready"], cards["undo"]), (2, None))
        self.assertEqual(self.undo()[1][-1]["reason"], "nothing_to_undo")

    def test_undo_after_you_kept_working_reverts_without_losing_your_commits(self):
        self.accept("t2")
        (self.repo / "mine.py").write_text("mine")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "my work after accepting")
        rc, out = self.undo()
        self.assertEqual((rc, out[-1]["ok"]), (0, True))
        self.assertIn("keeping your later work", out[-1]["how"])
        self.assertTrue((self.repo / "mine.py").exists())
        self.assertFalse((self.repo / "bye.py").exists())

    def test_undo_will_not_run_over_unsaved_work(self):
        self.accept("t2")
        (self.repo / "app.py").write_text("# mid-edit\n")
        rc, out = self.undo()
        self.assertEqual((rc, out[-1]["reason"]), (2, "unsaved"))
        self.assertEqual((self.repo / "app.py").read_text(), "# mid-edit\n")
        self.assertTrue((self.repo / "bye.py").exists())

    def test_undo_follows_the_latest_accept_only(self):
        self.accept("t1")
        self.accept("t2")
        self.undo()
        self.assertEqual([c["accepted"] for c in self.review()["commits"]], [False, True])
        self.undo()
        self.assertEqual([c["accepted"] for c in self.review()["commits"]], [False, False])


class TryItTests(AcceptCase):
    def test_a_separate_copy_opens_without_touching_the_project(self):
        head = self.head()
        rc, out = self.run_bridge("try", "--repo", str(self.repo), "--sha", self.shas["t2"])
        self.assertEqual((rc, out[-1]["ok"]), (0, True))
        copy = out[-1]["path"]
        self.assertTrue(os.path.exists(os.path.join(copy, "bye.py")))
        self.assertEqual((self.head(), (self.repo / "bye.py").exists()), (head, False))
        self.assertNotIn(str(self.repo), copy)

    def test_old_copies_are_cleared_away(self):
        paths = []
        for _ in range(4):
            paths.append(self.run_bridge("try", "--repo", str(self.repo), "--sha", self.shas["t1"])[1][-1]["path"])
            os.utime(paths[-1], (len(paths) * 10, len(paths) * 10))
        alive = [p for p in paths if os.path.exists(p)]
        self.assertEqual(len(alive), 3)                 # keeps the newest two, plus the one just made
        self.assertNotIn(paths[0], alive)
