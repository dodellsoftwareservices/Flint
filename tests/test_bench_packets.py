"""bench/packets.py refuses packets that could not have landed on 2026-10-11."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
import packets  # noqa: E402

WAVE = {"protected_paths": ["tools/verify.py", "verification/contract.json", "AGENTS.md"],
        "verify_required_for": ["core/", "plugin/"]}


def good(**kw):
    task = {
        "title": "Test that re-import of the same bundle is refused",
        "detail": "Add test_reimport_refused to tools/tests/test_ingress.py using make_fixture. Do not "
                  "modify tools/owner_data.py; if the test exposes a defect, stop and report it.",
        "acceptance": ["tools/tests/test_ingress.py::test_reimport_refused exists and passes",
                       "python3 tools/verify.py --profile local exits 0"],
        "allowed_paths": ["tools/tests/test_ingress.py"],
    }
    task.update(kw)
    return task


class PacketTests(unittest.TestCase):
    def test_a_well_formed_packet_has_no_problems(self):
        self.assertEqual(packets.problems(good(), WAVE), [])

    def test_gate_only_acceptance_is_refused(self):
        flaws = packets.problems(good(acceptance=[
            "python3 tools/verify.py --profile local exits 0 with no FAILED gates",
            "python3 -m pytest tools/tests -q passes with no lost assertions",
            "python3 tools/swarm_sandbox.py check reproducible-builds <worktree> passes"]), WAVE)
        self.assertTrue(any("already passes" in f for f in flaws), flaws)

    def test_a_title_restated_as_acceptance_is_not_specific(self):
        flaws = packets.problems(good(acceptance=["Test that re-import of the same bundle is refused"]), WAVE)
        self.assertTrue(any("already passes" in f for f in flaws), flaws)

    def test_missing_scope_and_globs_are_refused(self):
        self.assertTrue(any("allowed_paths is empty" in f for f in packets.problems(good(allowed_paths=[]), WAVE)))
        self.assertTrue(any("not a glob" in f for f in packets.problems(good(allowed_paths=["core/**"]), WAVE)))

    def test_a_pointer_detail_is_refused(self):
        flaws = packets.problems(good(detail="Render the task prompt first: python3 tools/swarm_sandbox.py prompt X. "
                                             "Do not push."), WAVE)
        self.assertTrue(any("points at a command" in f for f in flaws), flaws)

    def test_owner_only_files_need_a_person(self):
        flaws = packets.problems(good(allowed_paths=["tools/"]), WAVE)
        self.assertTrue(any("tools/verify.py" in f for f in flaws), flaws)
        self.assertEqual(packets.problems(good(allowed_paths=["tools/"], touches_protected=["tools/verify.py"]), WAVE), [])

    def test_rust_and_cpp_scope_needs_its_own_verification(self):
        flaws = packets.problems(good(allowed_paths=["core/src/trace.rs"]), WAVE)
        self.assertTrue(any("verification_commands is empty" in f for f in flaws), flaws)
        self.assertEqual(packets.problems(
            good(allowed_paths=["core/src/trace.rs"], verification_commands=["cd core && cargo test --all-targets"]),
            WAVE), [])

    def test_a_detail_with_no_boundary_is_flagged(self):
        flaws = packets.problems(good(detail="Add test_reimport_refused to tools/tests/test_ingress.py."), WAVE)
        self.assertTrue(any("what not to change" in f for f in flaws), flaws)

    def test_nothing_extra_is_demanded_without_wave_settings(self):
        self.assertEqual(packets.problems(good(allowed_paths=["core/src/trace.rs"])), [])


if __name__ == "__main__":
    unittest.main()
