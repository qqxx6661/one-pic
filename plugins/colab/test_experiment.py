"""Fast, offline contract tests. No account, model download or GPU required."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import experiment as experiment
import run as runner

SAMPLES = runner.ROOT.parents[1] / "public" / "demo"


class Contract(unittest.TestCase):
    def test_only_published_bytes(self):
        for clip, digest in experiment.CLIPS.items():
            self.assertEqual(hashlib.sha256(experiment.verified_sample(clip, SAMPLES)).hexdigest(), digest)
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "2.mp4").write_bytes(b"unexpected")
            with self.assertRaises(ValueError):
                experiment.verified_sample("2", tmp)
        with self.assertRaises(KeyError):
            experiment.verified_sample("../unknown")

    def test_segment_order_and_metrics(self):
        frames = [("2", ms, None) for ms in experiment.TIMES]
        query = next(iter(experiment.QUERIES))
        results = experiment.rank([query], frames, [[1, 2, 3, 4, 9, 8, 7, 6]])
        self.assertEqual([h["atMs"] for h in results[0]["hits"]], [8000, 12000, 6000])
        report = {"ocr": {"2": [{"atMs": 8000, "text": "江之电经过海边"}]}, "search": results}
        self.assertEqual(experiment.evaluate(report), {
            "top1": 1, "top3": 1, "queries": 1, "ocrExact": 1, "ocrTotal": 4, "summaries": 0})
        report["ocr"]["2"][0]["atMs"] = 10000
        self.assertEqual(experiment.evaluate(report)["ocrExact"], 0)

    def test_notebook_is_current_and_clean(self):
        nb = json.loads((runner.ROOT / "one_pic.ipynb").read_text(encoding="utf8"))
        self.assertEqual(nb, runner.notebook())
        for cell in nb["cells"]:
            if cell["cell_type"] == "code":
                self.assertEqual(cell["outputs"], [])
                compile("".join(cell["source"]), "<notebook>", "exec")
        compile(runner.cli_source(), "<cli>", "exec")

    def test_cli_default_cannot_provision(self):
        with patch.object(sys, "argv", ["run.py"]), patch.object(runner.subprocess, "run") as invoke:
            with contextlib.redirect_stdout(io.StringIO()):
                runner.main()
            invoke.assert_not_called()

    def test_cli_extracts_one_result_from_isolated_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "result.json"
            def invoke(args, **opts):
                self.assertEqual(args[1:4], ["run", "--gpu", "T4"])
                self.assertNotIn("--keep", args)
                code = Path(args[-1])
                self.assertEqual([code], list(Path(opts["cwd"]).iterdir()))
                self.assertEqual(code.read_text(encoding="utf8"), runner.cli_source())
                report = {"schema":"onepic.colab.v1", "errors":{}, "device":"test",
                          "seconds":{"total":1}, "peakMiB":None, "metrics":experiment.evaluate({})}
                return runner.subprocess.CompletedProcess(args, 0, "log\n" + runner.MARKER + json.dumps(report))
            with patch.object(sys, "argv", ["run.py", "--confirm", "--output", str(output)]), \
                 patch.object(runner.shutil, "which", return_value="/tmp/test-colab"), \
                 patch.object(runner.subprocess, "run", side_effect=invoke), \
                 contextlib.redirect_stdout(io.StringIO()):
                runner.main()
                self.assertEqual(json.loads(output.read_text())["device"], "test")


if __name__ == "__main__":
    unittest.main()
