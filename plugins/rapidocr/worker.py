"""One trusted, local CPU worker. Read the assigned video on fd 3, emit JSON lines."""
import base64
import json
import math
import os
import subprocess
import sys

import cv2
import numpy as np
import onnxruntime as ort

ort.disable_telemetry_events()
from rapidocr_onnxruntime import RapidOCR

# Require a seekable descriptor. Do not follow external URLs or playlists.
INPUT = ["-protocol_whitelist", "fd", "-format_whitelist", "mov,matroska", "-fd", "3"]


def run(args):
    os.lseek(3, 0, os.SEEK_SET)
    return subprocess.run(
        args, check=True, pass_fds=(3,), stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=45,
    ).stdout


def duration_ms():
    data = json.loads(run([
        "ffprobe", "-v", "error", *INPUT, "-select_streams", "V:0",
        "-show_entries", "stream=duration:format=duration", "-of", "json", "fd:",
    ]))
    duration = data["streams"][0].get("duration") or data["format"]["duration"]
    return math.ceil(float(duration) * 1000)


def sample(at_ms):
    raw = run([
        "ffmpeg", "-v", "error", "-nostdin", "-xerror", *INPUT,
        "-ss", str(at_ms / 1000), "-threads", "1", "-i", "fd:",
        "-map", "0:V:0", "-frames:v", "1",
        "-vf", "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease",
        "-vcodec", "png", "-threads", "1", "-f", "image2pipe", "-",
    ])
    return cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)


def recognize(image, engine):
    results, _ = engine(image)
    lines = [(text, float(score)) for _, text, score in results or [] if text and score >= 0.6]
    if not lines:
        return {"text": ""}
    height, width = image.shape[:2]
    ratio = min(1, 320 / max(height, width))
    small = cv2.resize(image, (max(1, round(width * ratio)), max(1, round(height * ratio))),
                       interpolation=cv2.INTER_AREA)
    ok, jpg = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 68])
    if not ok:
        raise ValueError("thumbnail")
    return {
        "text": "\n".join(text for text, _ in lines),
        "confidence": round(min(score for _, score in lines), 4),
        "preview": base64.b64encode(jpg).decode("ascii"),
    }


def main(done, step):
    cv2.setNumThreads(1)
    duration = duration_ms()
    if not 0 < duration <= 86_400_000:
        raise ValueError("duration")
    print(json.dumps({"durationMs": duration}), flush=True)
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1,
                      det_limit_side_len=640, det_limit_type="max")
    for at in range(done * step, duration, step):
        result = recognize(sample(at), engine)
        print(json.dumps({"atMs": at, **result}, allow_nan=False), flush=True)


if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]))
