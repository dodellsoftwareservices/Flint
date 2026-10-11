"""The task interviewer: a plain-language wish becomes a packet the swarm can finish.

The failures it exists to prevent are real ones from the first SkyRing shift: a stamina packet
whose scope left out the two files that pin a struct's size (it could never pass), and a
hit-arbitration packet that made a model search for a function nobody named.
"""
import json
from unittest.mock import patch

from swarm import bridge, interview
from tests.bridgekit import BridgeCase, git

DRAFT = {
    "summary": "Make the greeting friendlier.",
    "questions": [],
    "tasks": [{
        "title": "Make greet() say hello with a name",
        "detail": "In app.py, change greet() to take an optional name and return 'hello <name>'; "
                  "keep the no-argument call returning 'hi'.",
        "kind": "feature",
        "acceptance": ["greet('Ann') returns 'hello Ann'", "greet() still returns 'hi'",
                       "it should feel friendlier"],
        "allowed_paths": ["app.py", "tests/test_greet.py", "nowhere/at_all.py"],
        "plain_done": "Saying hello to a name works, and the old greeting still works."}],
    "notes": []}


class ParseTests(BridgeCase):
    def test_a_bare_object(self):
        self.assertEqual(interview.parse_draft(json.dumps(DRAFT))["tasks"][0]["title"],
                         "Make greet() say hello with a name")

    def test_a_fenced_reply_after_prose(self):
        text = "Here you go!\n```json\n" + json.dumps(DRAFT) + "\n```\nHope it helps."
        self.assertEqual(len(interview.parse_draft(text)["tasks"]), 1)

    def test_a_reply_cut_off_mid_way_keeps_the_tasks_that_finished(self):
        text = json.dumps(DRAFT)[:-40]               # the closing of the last field is gone
        self.assertTrue(interview.parse_draft(text)["tasks"])

    def test_a_question_instead_of_tasks(self):
        d = interview.parse_draft(json.dumps({
            "summary": "s", "questions": [{"ask": "Which screen?", "options": ["home", "settings"]},
                                          "a bare string question", {"ask": ""}],
            "tasks": []}))
        self.assertEqual([q["ask"] for q in d["questions"]], ["Which screen?", "a bare string question"])
        self.assertEqual(d["questions"][0]["options"], ["home", "settings"])

    def test_no_object_is_an_error(self):
        with self.assertRaises(ValueError):
            interview.parse_draft("I could not work out what you meant.")

    def test_the_size_of_a_plan_is_capped(self):
        many = {"summary": "s", "tasks": [{"title": f"step {i}", "detail": "d" * 50}
                                          for i in range(9)]}
        self.assertEqual(len(interview.parse_draft(json.dumps(many))["tasks"]), interview.MAX_TASKS)


class PacketTests(BridgeCase):
    def finish(self, **task):
        base = dict(DRAFT["tasks"][0], **task)
        return interview.finish_task(
            base, test_cmd="python3 -m unittest",
            exists=lambda p: (self.repo / p).is_file(), is_dir=lambda p: (self.repo / p).is_dir())

    def test_paths_are_made_real_new_files_allowed_and_inventions_dropped(self):
        task, warns = self.finish()
        self.assertEqual(task["allowed_paths"], ["app.py", "tests/test_greet.py"])
        self.assertTrue(any("tests/test_greet.py is a new file" in w for w in warns))
        self.assertTrue(any("nowhere/at_all.py" in w and "no such folder" in w for w in warns))

    def test_unsafe_paths_are_refused(self):
        task, warns = self.finish(allowed_paths=["../outside.py", "/etc/passwd", ".git/config",
                                                 "src/*.py", "app.py"])
        self.assertEqual(task["allowed_paths"], ["app.py"])
        self.assertEqual(sum("dropped" in w for w in warns), 4)

    def test_a_dot_directory_survives_the_leading_dot_slash_cleanup(self):
        (self.repo / ".github").mkdir()
        (self.repo / ".github" / "ci.yml").write_text("x")
        task, _ = self.finish(allowed_paths=["./.github/ci.yml"])
        self.assertEqual(task["allowed_paths"], [".github/ci.yml"])

    def test_a_directory_is_kept_with_its_slash(self):
        task, _ = self.finish(allowed_paths=["tests"])
        self.assertEqual(task["allowed_paths"], ["tests/"])

    def test_a_feeling_is_not_a_check_and_the_projects_checks_are_added(self):
        task, warns = self.finish()
        self.assertNotIn("it should feel friendlier", task["acceptance"])
        self.assertIn("The project's checks pass: python3 -m unittest", task["acceptance"])
        self.assertTrue(any("can't be run" in w and "feel friendlier" in w for w in warns))
        self.assertLessEqual(len(task["acceptance"]), interview.MAX_ACCEPTANCE)

    def test_a_task_with_nothing_checkable_is_flagged_for_a_person(self):
        task, warns = self.finish(acceptance=["make it nicer", "be smoother"])
        self.assertTrue(task["needs_attention"])
        self.assertEqual(task["acceptance"], ["The project's checks pass: python3 -m unittest"])

    def test_no_files_and_no_detail_are_flagged(self):
        task, warns = self.finish(allowed_paths=[], detail="fix it")
        self.assertTrue(task["needs_attention"])
        self.assertTrue(any("which files" in w for w in warns))
        self.assertTrue(any("thin detail" in w for w in warns))

    def test_a_project_with_no_checks_says_so(self):
        task, warns = interview.finish_task(
            dict(DRAFT["tasks"][0]), test_cmd=None, exists=lambda p: True, is_dir=lambda p: False)
        self.assertTrue(any("no automatic checks" in w for w in warns))
        self.assertTrue(task["needs_attention"])

    def test_vagueness_is_about_the_words_not_the_topic(self):
        self.assertTrue(interview.is_vague("make the jump feel smoother"))
        self.assertFalse(interview.is_vague("the jump test shows airtime above 0.4 seconds"))
        self.assertFalse(interview.is_vague("`python3 -m unittest` passes"))


class PreflightTests(BridgeCase):
    """The stamina packets: the change repeats a value that two other files pin."""

    def task(self):
        return {"title": "Let Skyrim supply the stamina pool through ErWorld",
                "detail": "Append two fields to ErWorld in core/src/ffi.rs; sizeof(ErWorld) grows.",
                "acceptance": ["verify passes"], "allowed_paths": ["core/src/ffi.rs"]}

    def grep(self, name):
        if name != "ErWorld":
            return []
        return [("core/src/ffi.rs", 648, "assert_eq!(size_of::<ErWorld>(), 36);"),
                ("plugin/src/Bridge.cpp", 8, "static_assert(sizeof(ErWorld) == 36);"),
                ("tools/verify.py", 197, '"static_assert(sizeof(ErWorld) == 36);\\n"'),
                ("tests/test_layout.py", 12, "self.assertEqual(sizeof(ErWorld), 36)"),
                ("docs/abi.md", 3, "ErWorld is 36 bytes: sizeof(ErWorld) == 36"),
                ("plugin/src/Bridge.cpp", 121, "ErWorld world{};")]

    def test_files_that_repeat_the_value_are_added_and_tests_are_reported(self):
        widened, tests = interview.related_checks(self.task(), self.grep)
        self.assertEqual(widened, ["plugin/src/Bridge.cpp", "tools/verify.py"])
        self.assertEqual(tests, [("tests/test_layout.py", 12)])     # docs and plain uses ignored

    def test_prepare_chains_the_steps_and_widens_in_the_open(self):
        draft = {"summary": "s", "questions": [], "notes": [],
                 "tasks": [dict(self.task(), kind="feature", plain_done="x"),
                           {"title": "Report what was spent", "detail": "x" * 60, "kind": "feature",
                            "acceptance": ["verify passes"], "allowed_paths": ["core/src/ffi.rs"],
                            "plain_done": ""}]}
        out = interview.prepare(draft, test_cmd="verify", exists=lambda p: True,
                                is_dir=lambda p: False, grep=self.grep)
        self.assertEqual([t["depends_on_previous"] for t in out["tasks"]], [False, True])
        self.assertEqual(out["widened"], [{"step": 1, "paths": ["plugin/src/Bridge.cpp", "tools/verify.py"]}])
        self.assertTrue(any("also allowed plugin/src/Bridge.cpp, tools/verify.py" in w for w in out["warnings"]))
        self.assertTrue(any("tests/test_layout.py:12" in w for w in out["warnings"]))
        self.assertIn("Step 1 of 2:", interview.preview(out, test_cmd="verify"))

    def test_a_question_blocks_queueing(self):
        out = interview.prepare({"summary": "", "tasks": [], "notes": [],
                                 "questions": [{"ask": "Which screen?", "options": []}]},
                                test_cmd="t", exists=lambda p: True, is_dir=lambda p: False)
        self.assertEqual(out["blocked"], "questions")

    def test_duplicate_titles_in_a_plan_are_dropped(self):
        t = {"title": "Same", "detail": "x" * 60, "kind": "feature", "acceptance": ["t passes"],
             "allowed_paths": ["a.py"], "plain_done": ""}
        out = interview.prepare({"summary": "", "questions": [], "notes": [], "tasks": [t, dict(t)]},
                                test_cmd="t", exists=lambda p: True, is_dir=lambda p: False)
        self.assertEqual(len(out["tasks"]), 1)


class BridgeInterviewTests(BridgeCase):
    def interview(self, reply, *extra, request="make greet friendlier"):
        res = {"ok": True, "text": reply if isinstance(reply, str) else json.dumps(reply),
               "requests": 3}
        with patch.object(bridge, "run_flint", return_value=res) as run:
            rc, out = self.run_bridge("interview", "--repo", str(self.repo), "--request", request, *extra)
        return rc, out[-1], run

    def test_a_wish_comes_back_as_a_checked_work_order_and_is_not_queued(self):
        rc, out, run = self.interview(DRAFT)
        self.assertEqual(rc, 0, out)
        task = out["tasks"][0]
        self.assertEqual(task["allowed_paths"], ["app.py", "tests/test_greet.py"])
        self.assertIn("The project's checks pass: python3 -m unittest", task["acceptance"])
        self.assertIn("You'll know it worked: Saying hello", out["preview"])
        self.assertEqual((out["queued"], out["queue_full"], out["duplicates"]), (0, False, []))
        self.assertEqual(self.run_bridge("queue-clear", "--repo", str(self.repo))[1][0].get("cleared", 0), 0)
        prompt = run.call_args.args[0]
        self.assertIn("make greet friendlier", prompt)
        self.assertIn("python3 -m unittest", prompt)
        self.assertIn("app.py", prompt)                             # the model is shown the project

    def test_answers_from_an_earlier_round_reach_the_prompt(self):
        answers = self.write_json("answers.json", [["Which greeting?", "the one on the home page"]])
        _, _, run = self.interview(DRAFT, "--answers-file", answers)
        self.assertIn("Which greeting? → the one on the home page", run.call_args.args[0])

    def test_questions_come_back_for_the_editor_to_ask(self):
        rc, out, _ = self.interview({"summary": "s", "tasks": [],
                                     "questions": [{"ask": "Which screen?", "options": ["a", "b"]}]})
        self.assertEqual((rc, out["blocked"], out["questions"][0]["ask"]), (0, "questions", "Which screen?"))

    def test_the_next_model_is_tried_when_one_cannot_draft(self):
        replies = [{"ok": False, "error": "model busy"}, {"ok": True, "text": json.dumps(DRAFT), "requests": 2}]
        with patch.object(bridge, "run_flint", side_effect=replies):
            rc, out = self.run_bridge("interview", "--repo", str(self.repo), "--request", "x")
        self.assertEqual((rc, out[-1]["ok"]), (0, True))
        self.assertEqual(out[-1]["requests"], 2)

    def test_when_nothing_drafts_the_answer_says_why(self):
        with patch.object(bridge, "run_flint", return_value={"ok": False, "error": "model busy"}):
            rc, out = self.run_bridge("interview", "--repo", str(self.repo), "--request", "x")
        self.assertEqual(rc, 2)
        self.assertIn("model busy", out[-1]["error"])

    def test_a_title_already_tried_is_reported(self):
        self.run_bridge("task", "--repo", str(self.repo), "--title", "Make greet() say hello with a name",
                        "--detail", "In app.py change greet to take a name; a test proves it")
        _, out, _ = self.interview(DRAFT)
        self.assertEqual(out["duplicates"], ["Make greet() say hello with a name"])


class BridgeQueueTests(BridgeCase):
    def packets(self, n=3):
        return [{"title": f"Step {i}", "detail": "In app.py, do thing %d carefully" % i,
                 "kind": "feature", "acceptance": [f"step {i} test passes"],
                 "allowed_paths": ["app.py"]} for i in range(1, n + 1)]

    def test_the_chain_is_queued_in_order_each_waiting_for_the_one_before(self):
        f = self.write_json("tasks.json", self.packets())
        rc, out = self.run_bridge("interview-queue", "--repo", str(self.repo), "--tasks-file", f)
        self.assertEqual((rc, out[0]["queued"]), (0, 3))
        rows = {r["title"]: r for r in bridge.swarmd.Queue().pending()}
        first, second, third = (rows[f"Step {i}"] for i in (1, 2, 3))
        self.assertFalse(first.get("depends_on"))
        self.assertEqual(second["depends_on"], [first["id"]])
        self.assertEqual(third["depends_on"], [second["id"]])
        self.assertEqual(first["allowed_paths"], ["app.py"])
        self.assertEqual(first["origin"], "cursor")

    def test_a_title_already_used_queues_nothing(self):
        self.run_bridge("task", "--repo", str(self.repo), "--title", "Step 2",
                        "--detail", "In app.py, change greet; a test proves it")
        f = self.write_json("tasks.json", self.packets())
        rc, out = self.run_bridge("interview-queue", "--repo", str(self.repo), "--tasks-file", f)
        self.assertEqual(rc, 2)
        self.assertIn("Step 2", out[0]["error"])
        self.assertEqual([r["title"] for r in bridge.swarmd.Queue().pending()], ["Step 2"])

    def test_a_chain_that_cannot_finish_is_taken_back(self):
        packets = self.packets()
        packets[2]["allowed_paths"] = ["../escape.py"]              # refused by the queue's scope check
        f = self.write_json("tasks.json", packets)
        rc, out = self.run_bridge("interview-queue", "--repo", str(self.repo), "--tasks-file", f)
        self.assertEqual((rc, out[0]["rolled_back"]), (2, 2))
        self.assertEqual(bridge.swarmd.Queue().pending(), [])
