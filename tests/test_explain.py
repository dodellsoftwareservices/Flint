"""Every state a task can be in, said so a person who never read the logs can act on it.

The fixtures are real: the notes the first SkyRing shift left on its tasks (a repeated size check
outside the packet's files, a hit-arbitration turn that searched without writing, three
provider outages in a row).
"""
import json
import time

from swarm import bridge, explain
from tests.bridgekit import BridgeCase

NOW = 1_791_750_000.0


def ids(plain):
    return [a["id"] for a in plain["actions"]]


class TaskStateTests(BridgeCase):
    def task(self, **kw):
        return {"id": "t1", "title": "Do it", "status": "retry", "attempts": 0, **kw}

    def test_running(self):
        p = explain.for_task(self.task(claimed=True), now=NOW)
        self.assertEqual((p["state"], p["headline"]), ("running", "Being worked on right now"))

    def test_waiting_on_another_task_names_it(self):
        p = explain.for_task(self.task(depends_on=["t0"]), now=NOW, titles={"t0": "Add the pool"})
        self.assertEqual(p["state"], "blocked")
        self.assertIn("“Add the pool”", p["headline"])

    def test_the_stamina_packet_needs_files_it_may_not_touch(self):
        note = ("packet defect: the failing check is at plugin/src/Bridge.cpp:8, tools/verify.py:197, "
                "outside allowed_paths. Widen the packet's allowed_paths or change that check on the "
                "base branch first; evidence: /x/attempts/t76")
        p = explain.for_task(self.task(status="retry", note=note), now=NOW)
        self.assertEqual(p["headline"], "This needs a file Flint isn't allowed to change")
        allow = next(a for a in p["actions"] if a["id"] == "allow")
        self.assertEqual(allow["paths"], ["plugin/src/Bridge.cpp", "tools/verify.py"])
        self.assertIn("Allow plugin/src/Bridge.cpp, tools/verify.py", allow["label"])

    def test_hit_arbitration_read_but_never_wrote(self):
        note = ("8 rounds; tools: search x5, read_file x3\nflint: Stopped after 8 rounds with no edit; "
                "the turn spent 70% of its budget exploring.")
        p = explain.for_task(self.task(note=note, not_before=NOW + 600), now=NOW)
        self.assertEqual(p["state"], "waiting")
        self.assertEqual(p["headline"], "The assistant read around but never started writing")
        self.assertIn("doesn't say which file", p["why"])
        self.assertEqual(ids(p)[0], "narrow")
        self.assertIn("tries again in about 10 minutes", p["why"])

    def test_checks_failed_quotes_the_first_problem(self):
        note = "repair budget/repeated failure\nFAIL: test_greet (tests.test_app.T)\nAssertionError: 'hi' != 'hello'"
        p = explain.for_task(self.task(note=note, last_stage="tests_failed", attempts=2), now=NOW)
        self.assertEqual(p["headline"], "The change it wrote broke the project's checks")
        self.assertIn("FAIL: test_greet", p["why"])
        self.assertIn("attempt 2", p["why"])

    def test_a_review_that_found_a_problem_says_what(self):
        note = '{"verdict": "request_changes", "findings": [{"severity": "major", "issue": "greet() crashes on None"}]}'
        p = explain.for_task(self.task(note=note), now=NOW)
        self.assertEqual(p["headline"], "A second model reviewed the change and found a real problem")
        self.assertIn("greet() crashes on None", p["why"])

    def test_outages_wait_without_blame(self):
        p = explain.for_task(self.task(note="provider unavailable: model kept failing mid-reply",
                                       harness_failures=3, not_before=NOW + 1800), now=NOW)
        self.assertEqual((p["state"], p["headline"]), ("waiting", "Waiting for a free model"))
        self.assertNotIn("drop", ids(p))
        self.assertIn("paid", ids(p))

    def test_a_parked_task_can_always_be_dropped(self):
        p = explain.for_task(self.task(status="parked", last_stage="rejected", note="x"), now=NOW)
        self.assertEqual(p["state"], "stuck")
        self.assertIn("drop", ids(p))

    def test_a_split_task_is_not_a_failure(self):
        p = explain.for_task(self.task(status="split"), now=NOW)
        self.assertEqual(p["headline"], "Flint cut this into smaller pieces")

    def test_an_unscoped_task_is_sent_to_the_interviewer(self):
        p = explain.for_task(self.task(status=None, scope_gap="nothing here names a file"), now=NOW)
        self.assertEqual((p["state"], ids(p)), ("stuck", ["narrow", "rewrite"]))

    def test_ready_but_not_running(self):
        p = explain.for_task(self.task(status=None), now=NOW, daemon_running=False)
        self.assertEqual((p["headline"], ids(p)), ("Ready, but Flint isn't running", ["start"]))

    def test_the_days_allowance_is_explained_with_its_reset(self):
        p = explain.for_task(self.task(status=None), now=NOW, daemon_running=True,
                             budget={"cap": 800, "remaining": 0, "resets_local": "8:00 PM"})
        self.assertIn("8:00 PM", p["why"])
        p = explain.for_task(self.task(status=None), now=NOW, daemon_running=True,
                             budget={"cap": None, "remaining": 0})
        self.assertEqual(p["headline"], "Next in line")          # no cap is not an empty cap

    def test_every_stage_the_harness_records_has_a_sentence(self):
        stages = ["out_of_scope", "exploration_exhausted", "no_change", "tests_failed", "rejected",
                  "weakened_tests", "baseline", "conflict", "agent_timeout", "request_budget",
                  "model_pool_exhausted", "review_error", "review_format_error", "model_error",
                  "interrupted", "deferred", "refused", None]
        for stage in stages:
            p = explain.for_task(self.task(last_stage=stage, note="x"), now=NOW)
            self.assertTrue(p["headline"] and p["why"], stage)
            self.assertNotRegex(p["headline"] + p["why"],
                                r"harness|trunk|worktree|exploration_exhausted|failure_class|\bgate\b", stage)

    def test_old_rows_without_a_recorded_stage_are_read_from_their_note(self):
        self.assertEqual(explain.infer_stage({"note": "no implementation changes: the turn never reached an edit"}), "no_change")
        self.assertEqual(explain.infer_stage({"note": "baseline red: tests failed"}), "baseline")
        self.assertIsNone(explain.infer_stage({"note": "something new"}))


class OverviewTests(BridgeCase):
    def test_what_is_going_on_in_one_line(self):
        self.assertEqual(explain.overview({"queue": [], "daemon_running": False})["headline"], "Nothing queued")
        o = explain.overview({"queue": [{}, {}], "daemon_running": False})
        self.assertEqual((o["headline"], o["actions"][0]["id"]), ("Flint isn't running", "start"))
        self.assertEqual(explain.overview({"queue": [{"claimed": True}], "daemon_running": True})["state"], "running")
        o = explain.overview({"queue": [{}], "daemon_running": True, "budget": {"cap": 800, "remaining": 0, "resets_local": "8:00 PM"}})
        self.assertIn("8:00 PM", o["why"])


class BridgePayloadTests(BridgeCase):
    def test_status_carries_a_plain_line_per_task_and_an_overview(self):
        self.run_bridge("task", "--repo", str(self.repo), "--title", "Fix app.py greet",
                        "--detail", "In app.py change greet() to say hello; a test proves it")
        rc, out = self.run_bridge("status", "--repo", str(self.repo))
        row = out[-1]["queue"][0]
        self.assertEqual(row["plain"]["state"], "ready")
        self.assertEqual(row["plain"]["headline"], "Ready, but Flint isn't running")
        self.assertEqual(out[-1]["overview"]["headline"], "Flint isn't running")
        self.assertEqual(row["allowed_paths"], [])

    def test_a_failed_attempt_leaves_its_stage_on_the_row(self):
        q = self.queue()
        t = q.add("Fix app.py greet", "In app.py change greet to say hello; a test proves it", "bugfix",
                  acceptance=["greet() returns hello"])
        q.release(t["id"], False, "8 rounds\nflint: Stopped after 8 rounds with no edit", defer=60,
                  failure_class="harness", stage="exploration_exhausted")
        row = q.get(t["id"])
        self.assertEqual((row["last_stage"], row["last_failure_class"]), ("exploration_exhausted", "harness"))
        rc, out = self.run_bridge("queue-get", "--repo", str(self.repo), "--id", t["id"])
        self.assertEqual(out[-1]["task"]["plain"]["headline"], "The assistant read around but never started writing")

    def test_parked_rows_explain_themselves_too(self):
        q = self.queue()
        t = q.add("Fix app.py greet", "In app.py change greet to say hello; a test proves it", "bugfix",
                  acceptance=["greet() returns hello"])
        q.release(t["id"], False, "weakened", failure_class="task", stage="weakened_tests", park=True)
        rc, out = self.run_bridge("parked", "--repo", str(self.repo))
        plain = out[-1]["parked"][0]["plain"]
        self.assertEqual(plain["headline"], "It tried to remove part of an existing test")
        self.assertIn("drop", ids(plain))
