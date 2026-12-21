"""Generate the bundled search terms with the same offline encoder as the AI image."""
import base64
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'plugins' / 'inference'))
from model import load

# Short concrete prompts. The Chinese display labels are suggestions, never captions.
terms = {
    '通用': 'an image',
    '海边': 'a photo of the beach by the ocean',
    '山峰': 'a photo of mountain peaks',
    '湖泊': 'a photo of a lake',
    '河流': 'a photo of a river',
    '森林': 'a photo of a forest',
    '草地': 'a photo of a grassy field',
    '日落': 'a photo of a sunset',
    '雪景': 'a snowy landscape',
    '夜景': 'a nighttime outdoor photo',
    '星空': 'a starry night sky',
    '蓝天': 'a blue sky with white clouds',
    '花卉': 'a photo of flowers',
    '树木': 'a photo of trees',
    '猫': 'a photo of a cat',
    '狗': 'a photo of a dog',
    '鸟': 'a photo of a bird',
    '牛': 'a photo of cattle',
    '马': 'a photo of a horse',
    '昆虫': 'a closeup photo of an insect',
    '火车': 'a photo of a train',
    '汽车': 'a photo of a car',
    '自行车': 'a photo of a bicycle',
    '船只': 'a photo of a boat',
    '飞机': 'a photo of an airplane',
    '街道': 'a street scene',
    '公路': 'a photo of a road',
    '桥梁': 'a photo of a bridge',
    '城市': 'a city skyline',
    '建筑': 'a photo of a building',
    '室内': 'an indoor room',
    '办公室': 'an office',
    '电脑': 'a laptop computer',
    '手机': 'a mobile phone',
    '食物': 'a photo of a meal',
    '饮品': 'a beverage in a glass',
    '咖啡': 'a cup of coffee',
    '甜点': 'a photo of dessert',
    '水果': 'a photo of fruit',
    '人物': 'a photo of a person',
    '合影': 'a group photo of people',
    '演出': 'a live concert on stage',
    '运动': 'people playing sports',
    '露营': 'a camping tent outdoors',
    '徒步': 'a person hiking outdoors',
    '烟花': 'fireworks in the sky',
    '篝火': 'a campfire outdoors',
    '截图': 'a screenshot of an app',
    '文档': 'a document with printed text',
    '票据': 'a paper receipt',
    '招牌': 'a sign with text',
    '图表': 'a chart or graph',
    '绘画': 'a painting or illustration',
}
if __name__ == '__main__':
    models = Path(sys.argv[1])
    for path, digest in [
        ('text_model_quantized.onnx', 'dbcd59207739cc2a222a881b766d32f37a7297e981f5f9594d36d52b741b0164'),
        ('spiece.model', 'ef78f86560d809067d12bac6c09f19a462cb3af3f54d2b8acbba26e1433125d6'),
    ]:
        with (models / path).open('rb') as source:
            assert hashlib.file_digest(source, 'sha256').hexdigest() == digest
    embed = load('text', models)
    vectors = {}
    for label, prompt in terms.items():
        v = np.asarray(embed(prompt.encode()))
        packed = np.rint(v * (127 / np.max(np.abs(v)))).astype('int8')
        vectors[label] = base64.b64encode(packed).decode()
    output = {'model': 'siglip-multilingual-256-int8-443f7a60', 'vectors': vectors}
    (root / 'server' / 'vision-terms.json').write_text(
        json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
