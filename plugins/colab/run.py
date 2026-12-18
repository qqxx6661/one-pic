"""Build the Colab notebook or opt in to a single, isolated CLI run."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
MARKER = "ONEPIC_REPORT_V1="


def bundled():
    deps = (ROOT / "requirements.txt").read_text().splitlines()
    source = (ROOT / "experiment.py").read_text(encoding="utf8")
    if "'''" in source:
        raise ValueError("Embedded Python string delimiter in experiment.py")
    return ((ROOT / "runtime.py").read_text(encoding="utf8") +
            f"\npackages = {deps!r}\nsource = r'''" + source + "'''\n")


def notebook():
    cells = []

    def add(name, text, code=True):
        cell = {"cell_type": "code" if code else "markdown", "id": name,
                "metadata": {"id": name}, "source": text.splitlines(keepends=True)}
        if code:
            cell.update(execution_count=None, outputs=[])
        cells.append(cell)

    add("onepic-intro", """# One Pic · 在视频里找到一帧
用 **4 段公开合成短片** 检查文字定位、中文画面搜索和视频概述。无需上传文件，不挂载云端硬盘，不访问私人图库。

1. 使用新的托管运行时。在「代码执行程序 / 运行时 → 更改运行时类型」中选一块可用 GPU，例如 T4。
2. 核对账户可用资源与消耗速率。运行会下载公开模型，可能消耗 Colab 计算单元。没有 GPU 可以选仅文字。
3. 用「全部运行」。最后一格可单独反复运行，切换文字或下载报告不会重跑模型。
4. 保存结果后断开并删除运行时。关闭标签页可能不会立即释放 GPU。

**隐私**　代码、示例、查询和输出在 Google 托管环境中处理，请只输入可公开的描述。模型从 Hugging Face 下载，不调用 Gemini 或其他在线推理接口。""", False)
    add("onepic-run", '''#@title 1 · 选择实验并运行
mode = "gpu" #@param ["gpu", "ocr"]
#@markdown gpu 测三项，ocr 仅测字幕。四道固定画面题外，可追加一个公开查询。
extra_query = "海边有没有电车" #@param {type:"string"}
report = None
''' + bundled() + '''
report = launch(source, packages, mode, extra_query)
print("各阶段耗时（秒）", report["seconds"])
''')
    add("onepic-results", '''#@title 2 · 查看结果，或换一个词查原文
exact_text = "海边" #@param {type:"string"}
#@markdown 想在 One Pic 网页上核对时间点，勾选 show_json 后复制最后一行。
show_json = False #@param {type:"boolean"}
download_json = False #@param {type:"boolean"}
''' + (ROOT / "presentation.py").read_text(encoding="utf8") + '''
if not globals().get("report"):
    raise RuntimeError("请先完成第 1 格。")
show(report, exact_text)
if show_json:
    print("把下面一整行复制到 One Pic → 插件中心 → GPU 加速 → 粘贴报告")
    print(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
if download_json:
    from google.colab import files
    # Colab opens the file asynchronously after the cell finishes.
    output = Path(tempfile.mkdtemp(prefix="onepic-download-")) / "onepic-report.json"
    output.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False), encoding="utf8")
    files.download(str(output))
''')
    add("onepic-review", """### 怎样判断结果
- **文字**　每两秒取样。逐字和起始时间同时匹配才计分。搜索「海边」应找到 2.mp4 的第 8 秒。
- **画面**　先裁掉字幕区。四个描述跨 32 帧排序，合并同一个四秒片段的重复结果。额外查询不计入分数。
- **总结**　每段视频独立描述第 2、6、10、14 秒的画面再汇总，人工核对开头、结尾和场景顺序。不分析音频，不能代表长视频效果。
- **报告**　勾选下载再运行第 2 格，结果只含示例编号、哈希、查询、识别结果、概述和指标，不含原视频。""", False)
    return {"nbformat": 4, "nbformat_minor": 5,
            "metadata": {"kernelspec": {"name": "python3", "display_name": "Python 3"},
                         "colab": {"name": "One Pic · 视频检索实验", "provenance": []}},
            "cells": cells}


def cli_source():
    return bundled() + f"""
result = launch(source, packages, 'gpu')
print('{MARKER}' + json.dumps(result, ensure_ascii=True, separators=(',', ':'), allow_nan=False))
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--build-notebook", action="store_true")
    parser.add_argument("--gpu", choices=["T4", "L4", "A100"], default="T4")
    parser.add_argument("--confirm", action="store_true", help="Start one billable runtime")
    parser.add_argument("--output", type=Path, default=Path("onepic-report.json"))
    args = parser.parse_args()
    if args.build_notebook:
        (ROOT / "one_pic.ipynb").write_text(
            json.dumps(notebook(), ensure_ascii=False, indent=1) + "\n", encoding="utf8")
        return
    print("仅发送实验代码。云端将下载四段公开合成短片和模型。请求 GPU", args.gpu)
    if not args.confirm:
        print("预览完成，没有启动实例。先用 colab usage 核对余额，确认后加 --confirm。")
        return
    if args.output.exists() or not args.output.parent.is_dir():
        parser.error("请选择已有目录下的新报告文件名")
    exe = shutil.which("colab")
    if not exe:
        parser.error("请先安装 google-colab-cli")
    with tempfile.TemporaryDirectory(prefix="onepic-") as temp:
        code = Path(temp) / "public_check.py"
        code.write_text(cli_source(), encoding="utf8")
        print("结束后用 colab sessions 确认实例已释放。", flush=True)
        proc = subprocess.run([exe, "run", "--gpu", args.gpu, "--timeout", "1650", str(code)],
                              cwd=temp, stdout=subprocess.PIPE, text=True, check=True)
    lines = [line[len(MARKER):] for line in proc.stdout.splitlines() if line.startswith(MARKER)]
    if len(lines) != 1:
        raise RuntimeError("未收到完整报告，请检查 Colab 执行日志与实例状态")
    result = json.loads(lines[0])
    if result.get("schema") != "onepic.colab.v1":
        raise ValueError("无法识别报告格式")
    with args.output.open("x", encoding="utf8") as f:
        json.dump(result, f, ensure_ascii=False, allow_nan=False, indent=2)
    from presentation import show
    show(result)
    print("已保存", args.output)
    if result["errors"]:
        raise SystemExit("部分阶段未完成，报告中已标记")


if __name__ == "__main__":
    main()
