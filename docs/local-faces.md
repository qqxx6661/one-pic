# 离线人物分组评估

0.23.2 仅在「规划中」展示这个方向。安装包和 Docker 镜像没有内置人脸模型，升级不会分析人脸。目标是让用户在自己的图库里找到同一个人的照片，由用户决定如何命名、合并或拆分。

## 适合先在 CPU 验证的模型

- [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) 定位人脸和关键点。测试的 2023mar 版约 228 KiB，模型目录标注 MIT。
- [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) 比较对齐后的人脸。测试的 2021dec 版约 37 MiB，模型目录标注 Apache 2.0。再分发前需保留许可和声明，并复核所选文件的来源。
- [OpenCV 验证结果](https://docs.opencv.org/4.x/d0/dd4/tutorial_dnn_face.html)中 SFace 在 LFW 上为 99.60%，跨年龄 CALFW 为 93.95%，跨姿态 CPLFW 为 91.05%。这些数字衡量两张人脸是否属于同一人。家庭图库中的自动分组还受到相似亲属、合照、儿童成长和图库规模影响。
- [InsightFace](https://github.com/deepinsight/insightface#license) 的代码与官方预训练权重许可不同。官方权重限非商业研究，暂不随产品分发。

## 离线可行性

使用 OpenCV 4.12.0 的 CPU 后端，限制为单线程，输入为公开测试图 [astronaut.png](https://github.com/scikit-image/scikit-image/blob/v0.22.0/skimage/data/astronaut.png) 和 [messi5.jpg](https://github.com/opencv/opencv/blob/4.x/samples/data/messi5.jpg)。本地执行检测、对齐和特征提取。前者与其 320 像素缩放版本的余弦相似度为 0.957，与另一张图片为 0.122。预热后重复处理一张 512 × 512 单人图 30 次，云端开发机的中位耗时约 36 毫秒，含 Python 和模型在内的进程峰值约 160 MiB。计时不含磁盘读取、图片解码、数据库写入或聚类。两张图只用于验证流程，NAS 上的速度及真实图库的误合并率仍待实测。

## 实现前的验收条件

1. 由管理员主动安装并选定范围。模型可离线导入。工作进程禁用网络，仅接收必要的缩小图像，不挂载整个图库。断网仍能完成检测、分组和检索。缺少模型时提示用户，绝不回退到云端识别。
2. 人脸框、特征向量、名称和分组均视为敏感数据。原图和裁剪只在本机处理，禁止写入日志或遥测。默认不保存额外的面部裁剪。清除索引时同时清除特征和派生数据，说明备份的保留范围。
3. 先按账号过滤可见文件，再生成建议、封面和数量。共享目录不自动共享人物姓名或其他账号的分组。移除授权、移出目录和删除文件后验证缓存、搜索和详情均不再泄露信息。
4. 先处理静态照片，单任务、低内存时暂缓。低置信度保留为未分组，支持撤回和纠错。用获授权的本地测试集分开统计漏检、误合并和误拆分，覆盖侧脸、低光、合照、相似亲属、年龄变化和不同肤色。优先降低误合并。该功能不能用于账号登录或权限判断。
