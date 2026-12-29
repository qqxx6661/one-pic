FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libgomp1 && \
    rm -rf /var/lib/apt/lists/* && \
    pip install --no-cache-dir --only-binary=:all: \
        numpy==2.2.6 opencv-python-headless==4.12.0.88 onnxruntime==1.23.2 \
        pyclipper==1.4.0 Shapely==2.1.2 PyYAML==6.0.3 Pillow==12.2.0 \
        six==1.17.0 tqdm==4.67.1 sentencepiece==0.2.1 && \
    pip install --no-cache-dir --no-deps rapidocr-onnxruntime==1.4.4 && \
    mkdir -p /run/onepic-ai /models && chown 10001:10001 /run/onepic-ai
# Apache-2.0 SigLIP multilingual, separate quantized encoders. No runtime download.
ADD --chmod=0444 --checksum=sha256:9dd7c669514965a47cd1013c8069f2cb144b3e45786c0cf5ec363f283780bc7c \
    https://huggingface.co/pulsejet/siglip-base-patch16-256-multilingual-onnx/resolve/443f7a60fb4cd33e220fcf9e6a9a1fdc948e8d82/onnx/vision_model_quantized.onnx /models/
ADD --chmod=0444 --checksum=sha256:dbcd59207739cc2a222a881b766d32f37a7297e981f5f9594d36d52b741b0164 \
    https://huggingface.co/pulsejet/siglip-base-patch16-256-multilingual-onnx/resolve/443f7a60fb4cd33e220fcf9e6a9a1fdc948e8d82/onnx/text_model_quantized.onnx /models/
ADD --chmod=0444 --checksum=sha256:ef78f86560d809067d12bac6c09f19a462cb3af3f54d2b8acbba26e1433125d6 \
    https://huggingface.co/pulsejet/siglip-base-patch16-256-multilingual-onnx/resolve/443f7a60fb4cd33e220fcf9e6a9a1fdc948e8d82/spiece.model /models/
# MIT YuNet face detector and Apache-2.0 SFace recognizer from OpenCV Zoo. No runtime download.
ADD --chmod=0444 --checksum=sha256:8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 \
    https://github.com/opencv/opencv_zoo/raw/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/face_detection_yunet_2023mar.onnx /models/
ADD --chmod=0444 --checksum=sha256:0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 \
    https://github.com/opencv/opencv_zoo/raw/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface/face_recognition_sface_2021dec.onnx /models/
COPY --chmod=0444 model.py service.py NOTICE LICENSE /app/
USER 10001:10001
CMD ["python","service.py"]
