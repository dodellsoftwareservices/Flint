"""A temporary repository, isolated daemon state and a way to run bridge commands in-process.

Shared by the tests of the commands a person drives from the editor (interview, explain,
review and accept), so each one starts from a real git repository with a real queue."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from swarm import bridge, swarmd


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                          text=True).stdout.strip()


class BridgeCase(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name).resolve()     # /var/... is /private/var/...: one spelling, or the repo looks untuned
        (self.root / "configs").mkdir()
        for name in ("state", "logs", "wt"):
            (self.root / name).mkdir()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        for a in (["init", "-q", "-b", "main"], ["config", "user.email", "t@e.invalid"],
                  ["config", "user.name", "T"]):
            git(self.repo, *a)
        (self.repo / "app.py").write_text("def greet():\n    return 'hi'\n")
        (self.repo / "tests").mkdir()
        (self.repo / "tests" / "test_app.py").write_text("from app import greet\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "baseline")
        self.default = self.root / "config.json"
        self.default.write_text(json.dumps(
            {"repo": str(self.repo), "base_branch": "main", "test_cmd": "python3 -m unittest",
             "models": ["a:free", "b:free"], "python": sys.executable, "workers": 1}))
        for attr, value in (("HERE", self.root), ("CONFIG", self.default),
                            ("STATE", self.root / "state"), ("LOGS", self.root / "logs"),
                            ("EXAMPLE", self.root / "config.example.json"),
                            ("wt_root", lambda: self.root / "wt" / "repo")):
            p = patch.object(swarmd, attr, value)
            p.start()
            self.addCleanup(p.stop)
        # The day's request counter is shared machine state; a test must not depend on it.
        class Budget:
            def __init__(self, *a, **kw): pass
            def snapshot(self):
                return {"spent_today": 0, "usable": 600, "cap": 800, "reserve": 200, "remaining": 600,
                        "resets_utc": "2099-01-01T00:00+00:00", "resets_local": "8:00 PM",
                        "hours_to_reset": 5.0, "owner_window_now": False}
        p = patch.object(swarmd, "Budget", Budget)
        p.start()
        self.addCleanup(p.stop)
        p = patch.object(bridge, "CONSULT", self.root / "consult" / "learn.json")
        p.start()
        self.addCleanup(p.stop)
        p = patch.dict(os.environ, {"OPENROUTER_API_KEY": "sk-or-test"})
        p.start()
        self.addCleanup(p.stop)
        os.environ.pop("FLINT_SWARM_CONFIG", None)

    def run_bridge(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = bridge.main(list(argv))
        return rc, [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]

    def queue(self):
        """The repository's own queue, with its state directory selected as the bridge would."""
        from swarm.app import SwarmApplication
        return SwarmApplication.for_repo(str(self.repo), daemon=swarmd).queue()

    def write_json(self, name, value):
        path = self.root / name
        path.write_text(json.dumps(value))
        return str(path)
