"""Synthetic ground truth. No private pictures, model output or network access."""
import json
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont

# Every language group includes a 12 MP tiny-text case, a sign, a receipt,
# a dark background, a tilted label and a screen with multiple lines.
rows = {
    "zh": ["海边的咖啡店 营业时间", "上海虹桥火车站", "苹果汁 两杯\n合计 二十八元",
           "请保管好随身物品", "春天的旅行日记", "照片与视频\n搜索画面中的文字"],
    "en": ["The coffee shop by the sea", "CENTRAL STATION", "Fresh juice x 2\nTotal 28.00",
           "Keep your belongings safe", "A spring journey", "Photos and videos\nSearch for text in pictures"],
    "mixed": ["海边的咖啡店 营业时间 09:30", "上海 Shanghai T2", "苹果 Apple 2 kg\n合计 CNY 28.00",
              "登机口 Gate A12", "周末 Weekend 2026", "家庭相册 Family\n照片备份 Backup 08:45"],
}
layouts = [(4032, 3024, 32), (1920, 1080, 78), (1440, 1920, 54),
           (1280, 720, 44), (2000, 1200, 58), (1440, 1920, 61)]
root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
truth = {}
for lang, labels in rows.items():
    for i, (label, (w, h, size)) in enumerate(zip(labels, layouts)):
        key = f"{lang}-{i}.jpg"
        bg, ink = ("#18243b", "#fffaf0") if i == 3 else ("#f8f8f6", "#172235")
        card = Image.new("RGB", (w, h), bg)
        draw = ImageDraw.Draw(card)
        font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", size, index=2)
        pos = (w // 2, h // 2)
        box = draw.multiline_textbbox(pos, label, font=font, anchor="mm", spacing=14)
        assert box[0] > 0 and box[2] < w
        draw.multiline_text(pos, label, font=font, fill=ink, anchor="mm", spacing=14)
        if i == 4:
            card = card.rotate(9, Image.Resampling.BICUBIC, fillcolor=bg)
        card.save(root / key, quality=90)
        truth[key] = label
# Hold a second, harder set out of the clean-case pass criteria.
difficult = [
    ("zh", "取件码 甲乙丙", "演出开始前请关闭手机", "路口向右转"),
    ("en", "Order number: R0B-82", "Airport express platform 6", "Do not enter"),
    ("mixed", "订单号 AB-00271", "旅客服务 Service Center", "北京 South Gate 3"),
]
for lang, *labels in difficult:
    for i, label in enumerate(labels):
        key = f"hard_{lang}-{i}.jpg"
        truth[key] = label
        bg, ink, size, angle = [("#f2eee7", "#a2a19d", 45, 0), ("#192334", "#eeeeec", 21, 0),
                                ("#187c66", "#FFFFFF", 62, 24)][i]
        card = Image.new("RGB", (4032, 3024), bg)
        font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", size, index=2)
        ImageDraw.Draw(card).text((2016, 1512), label, font=font, anchor="mm", fill=ink)
        if angle:
            card = card.rotate(angle, Image.Resampling.BICUBIC, fillcolor=bg)
        card.save(root / key, quality=65)
Image.new("RGB", (1440, 900), "white").save(root / "blank.jpg")
truth["blank.jpg"] = ""
(root / "truth.json").write_text(json.dumps(truth, ensure_ascii=False))
