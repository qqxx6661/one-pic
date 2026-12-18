"""Plain text rendering keeps user queries and model outputs out of notebook HTML."""


def show(report, exact="海边"):
    m = report["metrics"]
    print("设备", report["device"], "· 总耗时（秒）", report["seconds"].get("withSetup", report["seconds"]["total"]))
    if report["peakMiB"] is not None:
        print("PyTorch 峰值显存", report["peakMiB"], "MiB")
    for stage, error in report["errors"].items():
        print("未完成", stage, error, "· 请查阅上方日志")
    if m["ocrTotal"]:
        print(f'\n原文与起始时间完全匹配 {m["ocrExact"]}/{m["ocrTotal"]}')
        found = False
        for clip, rows in report["ocr"].items():
            for row in rows:
                if exact in row["text"]:
                    found = True
                    print(f'{clip}.mp4  {row["atMs"]/1000:g} 秒  {row["text"]}')
        if not found:
            print("未找到原文", exact)
    if m["queries"]:
        print(f'\n画面检索 · 固定四题首选命中 {m["top1"]}/4，前三命中 {m["top3"]}/4')
        for row in report["search"]:
            print(row["query"], " → ", "、".join(
                f'{h["clip"]}.mp4 {h["atMs"]/1000:g} 秒' for h in row["hits"]))
    if m["summaries"]:
        print("\n按时间采样的视觉概述 · 请人工核对有无遗漏或编造")
        for clip, row in report["summaries"].items():
            print(f'{clip}.mp4  {row["text"]}')
            for ms, caption in zip(row["evidenceMs"], row.get("captions", [])):
                print(f'  {ms // 1000} 秒  {caption}')
