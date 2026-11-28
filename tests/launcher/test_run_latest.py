import importlib.util
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "run_latest", Path(__file__).resolve().parents[2] / "scripts/run_latest.py"
)
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.remote = self.base / "remote"
        self.root = self.base / "checkout"
        self.git("init", "--initial-branch=main", str(self.remote))
        self.git("-C", str(self.remote), "config", "user.email", "test@example.invalid")
        self.git("-C", str(self.remote), "config", "user.name", "Launcher test")
        (self.remote / "version.txt").write_text("published main")
        self.git("-C", str(self.remote), "add", ".")
        self.git("-C", str(self.remote), "commit", "-m", "Initial version")
        self.git("clone", str(self.remote), str(self.root))
        self.git("-C", str(self.root), "checkout", "-b", "my-work")
        (self.root / "version.txt").write_text("unsaved local edits")
        (self.root / "run.py").write_text("local launcher")

    def git(self, *args):
        return subprocess.run(["git", *args], check=True, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout.strip()

    def test_fetches_new_main_without_switching_branch_or_using_local_edits(self):
        (self.remote / "version.txt").write_text("newest published main")
        self.git("-C", str(self.remote), "commit", "-am", "New published version")
        expected = self.git("-C", str(self.remote), "rev-parse", "HEAD")
        before = self.git("-C", str(self.root), "status", "--porcelain")
        commit = launcher.latest_commit(self.root)
        source = launcher.snapshot(self.root, commit, self.base / "cache")
        self.assertEqual(commit, expected)
        self.assertEqual((source / "version.txt").read_text(), "newest published main")
        self.assertFalse((source / "run.py").exists())
        self.assertEqual((self.root / "run.py").read_text(), "local launcher")
        self.assertEqual((self.root / "version.txt").read_text(), "unsaved local edits")
        self.assertEqual(self.git("-C", str(self.root), "branch", "--show-current"), "my-work")
        self.assertEqual(self.git("-C", str(self.root), "status", "--porcelain"), before)

    def test_failed_fetch_does_not_silently_use_stale_main(self):
        self.git("-C", str(self.root), "remote", "set-url", "origin", str(self.base / "missing"))
        with self.assertRaises(subprocess.CalledProcessError):
            launcher.latest_commit(self.root)

    def test_only_reuses_successful_build_for_same_commit_and_node(self):
        source = self.base / "build"
        source.mkdir()
        (source / ".next").mkdir()
        (source / ".next/BUILD_ID").write_text("test build")
        with patch.object(launcher, "run") as commands:
            launcher.prepare(source, "first", "24.0.0")
            self.assertEqual(commands.call_count, 2)
            commands.reset_mock()
            launcher.prepare(source, "first", "24.0.0")
            commands.assert_not_called()
            launcher.prepare(source, "second", "24.0.0")
            self.assertEqual(commands.call_count, 2)
            commands.reset_mock()
            launcher.prepare(source, "second", "24.1.0")
            self.assertEqual(commands.call_count, 2)

    def test_failed_build_is_not_marked_ready(self):
        source = self.base / "failed-build"
        source.mkdir()
        with patch.object(launcher, "run", side_effect=subprocess.CalledProcessError(1, "npm")):
            with self.assertRaises(subprocess.CalledProcessError):
                launcher.prepare(source, "first", "24.0.0")
        self.assertFalse((source / ".launcher-build.json").exists())

    def test_uses_another_port_instead_of_opening_an_existing_server(self):
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen()
            port = occupied.getsockname()[1]
            if port > 65435:
                self.skipTest("Ephemeral port is too close to the upper limit")
            self.assertGreater(launcher.free_port(port), port)


if __name__ == "__main__":
    unittest.main()
