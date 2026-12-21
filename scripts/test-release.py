"""Exercise the release sequence without publishing or contacting GitHub."""
import unittest
from unittest.mock import Mock, patch
import release

SHA = 'a' * 40


class DesktopTests(unittest.TestCase):
    def publish(self, tag='', branch='', head=SHA, failed=False):
        self.calls = Mock()
        self.calls.output.side_effect = [tag, branch]
        self.calls.remote_head.return_value = head
        if failed:
            self.calls.desktop_runs.side_effect = SystemExit("Build failed")
        with patch.multiple(release, output=self.calls.output, desktop_runs=self.calls.desktop_runs,
                            clean=self.calls.clean, remote_head=self.calls.remote_head,
                            wait_workflow=self.calls.wait, subprocess=self.calls.process):
            release.publish_desktop("1.2.3", SHA)

    def test_verified_commit(self):
        self.publish()
        self.calls.desktop_runs.assert_called_once_with(SHA)
        self.calls.clean.assert_called_once_with(SHA)
        self.calls.process.run.assert_called_once_with(
            ["git", "push", "origin", SHA + ":refs/heads/ci/release-assets"], check=True)
        self.calls.wait.assert_called_once_with("release.yml", "ci/release-assets", SHA)

    def test_resume(self):
        self.publish(branch=SHA + "\trefs/heads/ci/release-assets")
        self.calls.process.run.assert_not_called()
        self.calls.wait.assert_called_once()

    def test_existing_tag(self):
        self.publish(tag=SHA + "\trefs/tags/v1.2.3")
        self.calls.process.run.assert_not_called()
        self.calls.wait.assert_not_called()

    def test_failed_build_or_superseded_release(self):
        for kwargs in [dict(head="other"), dict(failed=True)]:
            with self.assertRaises(SystemExit):
                self.publish(**kwargs)
            self.calls.process.run.assert_not_called()
            self.calls.wait.assert_not_called()


if __name__ == "__main__":
    unittest.main()
