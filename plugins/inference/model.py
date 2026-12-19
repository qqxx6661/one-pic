"""Offline inference. The worker sees a decoded frame or query, never a media path."""
from pathlib import Path
import re

import numpy as np
import onnxruntime as ort
from PIL import Image
from io import BytesIO

ort.disable_telemetry_events()


def open_image(data):
    with Image.open(BytesIO(data), formats=["JPEG"]) as image:
        if max(image.size) > 2400:
            raise ValueError("Oversized frame")
        return image.convert("RGB")


def load(kind, root):
    if kind == "ocr":
        import cv2
        from rapidocr_onnxruntime import RapidOCR

        from rapidocr_onnxruntime.ch_ppocr_det.utils import DetPreProcess

        cv2.setNumThreads(1)
        engine = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1,
                          det_limit_type="max", max_side_len=2400)
        # RapidOCR 1.4.4 otherwise ignores det_limit_side_len for max and
        # selects 2000 on large images. Bound only detection. Recognition
        # still crops the full frame, preserving small glyphs.
        det = engine.text_det
        preprocess = DetPreProcess(1664, "max", det.mean, det.std)
        det.get_preprocess = lambda _size: preprocess

        def read(data):
            img = np.asarray(open_image(data))
            lines, _ = engine(np.ascontiguousarray(img[:, :, ::-1]))
            words = [(text.strip(), float(score)) for _, text, score in lines or ()
                     if text.strip() and score >= 0.55]
            return {"text": "\n".join(w for w, _ in words)[:8192],
                    "confidence": min((s for _, s in words), default=0)}

        return read

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.enable_mem_pattern = False
    opts.enable_cpu_mem_arena = False
    opts.add_session_config_entry("session.disable_prepacking", "1")
    model = ort.InferenceSession(str(Path(root) / (kind + "_model_quantized.onnx")),
                                 opts, providers=["CPUExecutionProvider"])
    if kind == "text":
        import sentencepiece as sp
        tokenizer = sp.SentencePieceProcessor(model_file=str(Path(root) / "spiece.model"))

    def embed(data):
        if kind == "vision":
            photo = open_image(data).resize((256, 256), Image.Resampling.BICUBIC)
            values = np.asarray(photo, dtype=np.float32) / 127.5 - 1
            feed = {"pixel_values": values.transpose(2, 0, 1)[None]}
        else:
            text = re.sub(r"\s+", " ", data.decode().lower()).strip()
            ids = tokenizer.encode(text)[:63]
            feed = {"input_ids": np.array([ids + [tokenizer.eos_id()] * (64 - len(ids))], np.int64)}
        vec = model.run(["pooler_output"], feed)[0][0]
        norm = np.linalg.norm(vec)
        if not np.isfinite(norm) or norm <= 0:
            raise ValueError("Invalid embedding")
        return (vec / norm).tolist()

    return embed
