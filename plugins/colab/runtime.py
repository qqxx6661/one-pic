"""Colab entry point. The builder embeds the reviewed source and dependencies, never a folder."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def launch(source, packages, mode, query=""):
    if mode not in ("ocr", "gpu"):
        raise ValueError("请选择仅文字或完整 GPU 实验")
    if mode == "gpu":
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError("当前没有 GPU。请更改运行时类型并重新连接，或在第一格选择仅文字。")
        print("已分配", torch.cuda.get_device_name(0), flush=True)
    start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="onepic-") as temp:
        root = Path(temp)
        # Fresh subprocess: avoid stale imports from the preloaded notebook kernel.
        subprocess.run([sys.executable, "-m", "venv", "--system-site-packages", "--without-pip",
                        str(root / "env")], check=True, timeout=60)
        python = str(root / "env/bin/python")
        deps = packages[:1] if mode == "ocr" else packages
        print("正在准备本次实验的依赖…", flush=True)
        subprocess.run([python, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                        "--no-cache-dir", *deps], check=True, timeout=300, cwd=root)
        script = root / "experiment.py"
        script.write_text(source, encoding="utf8")
        report = root / "result.json"
        subprocess.run([python, "-u", str(script), "--mode", mode, "--query=" + query,
                        "--output", str(report)], check=True, timeout=1200, cwd=root)
        result = json.loads(report.read_text(encoding="utf8"))
    result["seconds"]["withSetup"] = round(time.monotonic() - start, 2)
    return result
