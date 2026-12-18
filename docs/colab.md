# 在 Google Colab 试跑视频插件

[打开笔记本](https://colab.research.google.com/github/qqxx6661/one-pic/blob/ac85d0c59c2bb396b47c98005c8a0096e889951b/plugins/colab/one_pic.ipynb) · [查看及核对报告](https://qqxx6661.github.io/one-pic/#colab) · [检查实验代码](../plugins/colab/experiment.py)

## 直接看效果

在示例站的「插件中心 → GPU 加速」点击「查看实测」。试试在「文字」里输入“海边”，或在「画面」里点“海岸旁的绿色列车”下的第一个时间点。「概述」每段都有四个可播放的采样时间，方便核对模型描述。页面不会自动启动 Colab。

[桌面画面检索](preview/colab.webp) · [手机核对片段](preview/colab-mobile.webp)

## 公开样本复测

测试环境是标准 GitHub Actions Linux CPU。这里的数字没有测到 Colab 的 GPU 速度、显存或计算单元用量。报告来自[完整运行记录](https://github.com/qqxx6661/one-pic/actions/runs/50250224321)，可查看[随前端发布的 JSON](../src/colab-example.json)。

| 查询或检查 | 核对方式 | 结果 |
| --- | --- | --- |
| 16 条中文字幕 | 原文和首次出现时间同时正确 | 16 条匹配 |
| 海岸旁的绿色列车 | 第一个结果落在 2 号短片第 8 至 12 秒 | 第 8 秒 |
| 有一只棕色的小狗 | 第一个结果落在 5 号短片第 8 至 12 秒 | 第 10 秒 |
| 夜晚户外燃烧的篝火 | 第一个结果落在 11 号短片第 12 至 16 秒 | 第 12 秒 |
| 树林之间蜿蜒的柏油路 | 第一个结果落在 16 号短片第 4 至 8 秒 | 第 4 秒 |
| 海边有没有电车 | 附加查询，不计入固定题成绩 | 2 号短片第 8 秒 |

[最初直接把四帧交给模型](https://github.com/qqxx6661/one-pic/actions/runs/50248980146)时，11 号短片的概述漏掉了结尾的营地。[分段描述后再汇总](https://github.com/qqxx6661/one-pic/actions/runs/50249582579)保留了帐篷和篝火。四条样本均有概述，这只是生成覆盖数。人工核对发现模型仍推断了列车停靠、船在航行等单帧无法证明的状态或动作。检索能找到相近的片段，但没有在“视频里不存在目标”的负例上校准，不能把第一名当成存在性证明。

同一版按片段描述再汇总的流程在两次托管 CPU 测试中分别用时 189.52 秒和 304.83 秒，含模型下载和加载，不含环境安装。后一次的概述阶段用时 279.26 秒，远高于画面检索的 19.38 秒和 OCR 的 3.84 秒。**建议优先在 GPU 上测概述**。同样的短片、相同模型版本和查询才方便比较，计费请另看 Colab 的实际消费记录。

每个合成镜头都持续 4 秒。当前结果不代表家庭录像、其他语言、手写字、快速切换的画面或长视频。后续应另用有授权的连续视频验证切镜、自适应采样、时间误差和无命中处理。

## 用自己的 Colab 额度测试

1. 进入笔记本，在 Google 官方页面登录。先确认 **Colab 计算单元余额、可用 GPU 和消耗速率**。Google AI Ultra 的其他 AI 点数无法直接用来推算可用 GPU 时长。实际可用资源、地区、账号权益和限制以 [Colab](https://colab.research.google.com/) 及 [Google AI 方案](https://one.google.com/about/google-ai-plans/) 页面为准。
2. 使用全新的托管运行时，选择可用的 GPU，例如 T4。默认 `gpu` 模式测三项，`ocr` 模式只用 CPU 做文字识别。可在第 1 格额外填写一句公开的中文画面描述。点击「全部运行」会安装依赖、拉取样本并执行模型。完整实验首次需下载数 GB 权重。
3. 第 2 格可更改原文查询，勾选 `show_json` 并单独运行这一格，就能复制末尾整行 JSON。也可以勾选 `download_json` 下载报告。完成后在 Colab **断开并删除运行时**，核对余额变化。关闭标签页可能不会立即释放实例。
4. 在上方示例站点「粘贴报告」，粘贴 JSON，点击「读取报告」。内容只保留在当前页面内存里。播放器只接受固定样本编号和合法时间，不加载报告中的媒体地址。刷新页面可清除报告。报告指标由执行者提供，样本摘要校验不能证明提交者身份。

如果笔记本提示没有 GPU，请检查当前运行时类型和余额。阶段失败会在报告中显示错误类型，已完成的步骤可以查看。安装和推理子进程分别设有 300 秒和 1200 秒的等待上限，超时或断线仍需手动核对实例。耗时字段包含采样和模型加载，`withSetup` 另计安装，均不等同于计费时长。峰值显存仅记录 PyTorch 分配量。

## 实验范围与隐私

- 仅使用仓库中的 2、5、11、16 号合成 MP4。每条 16 秒、每个镜头 4 秒。脚本只从固定 Git 提交读取文件，先核对 SHA-256。没有任意文件上传、网盘挂载或 NAS 连接功能。用户查询、模型输出和运行日志可能在 Google 托管环境中留存。不要输入私人查询、密钥或媒体地址。
- 原文识别用 RapidOCR 在 CPU 上每两秒取一帧。文字和起始采样时间均与人工标注一致才计为命中。OCR 可能漏掉短暂、小型、模糊或滚动文字。
- 画面检索用 [SigLIP 2](https://huggingface.co/google/siglip2-base-patch16-224) 在 32 帧中直接做图文匹配。模型看不到底部 21% 的字幕区域，也不接收预设文字或标签。同一个四秒片段只保留得分最高的一帧。四道固定题以正确视频和时间区间共同计分，附加查询不参与分数。
- [Qwen3-VL 2B](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct) 分别描述每条视频第 2、6、10、14 秒的四幅画面，再由同一个模型汇总这四条描述。它也看不到底部字幕。模型依次加载，GPU 支持时使用 BF16，否则用 FP16。没有收听音轨、识别快速动作或评估真实长视频。一段概述成功生成只表示流程完成，仍需人工核对内容。
- Colab 插件用于手动实验。家庭设备离线、任务积压或插件启用都不会自动外发任何内容。私人图库不会导入这些测试结果。可参考 [Colab FAQ](https://research.google.com/colaboratory/faq.html) 和[隐私设计](gpu-and-privacy.md)。

## 可选的命令行运行

需 Linux 或 macOS 和 [官方 Colab CLI](https://github.com/googlecolab/google-colab-cli)。在本机完成 Google 登录，凭据留在本机。以下命令在仓库根目录运行。

~~~bash
uv tool install google-colab-cli==0.8.1
colab usage
python3 plugins/colab/run.py
~~~

最后一行默认只预览。确认后方可申请一次临时实例。

~~~bash
python3 plugins/colab/run.py --confirm --gpu T4 --output onepic-report.json
colab sessions
~~~

本地包装器只将临时生成的实验代码交给 `colab run`，从标准输出中提取 JSON。不会打包仓库、私人媒体或本机查询。CLI 会尝试释放实例，异常退出或中断后也要检查 `colab sessions`，必要时用 `colab stop -s 会话名` 停止对应实验。Windows 建议用网页笔记本。

## 复测与维护

- 离线逻辑测试运行 `python3 -m unittest discover -s plugins/colab`。已安装本机 RapidOCR 插件时，用对应 Python 执行 `python3 plugins/colab/experiment.py --mode ocr --fixtures public/demo --output onepic-report.json`。输出文件必须尚不存在。
- `python3 plugins/colab/run.py --build-notebook` 从同一份代码重新生成笔记本。更新后核对公开版本链接。代码和四条视频有固定版本，模型运行时从公开仓库下载指定提交的安全张量权重，报告记录实际模型版本。运行时、模型或库的变化都可能影响结果。
- [公开模型测试工作流](../.github/workflows/video-check.yml) 仅按需在标准 GitHub 托管 Linux CPU 上复测。提交信息中含 `[test-models]` 的开发分支推送才执行模型下载，普通提交只做轻量测试。报告为公开测试数据，不可传入私人素材、个人查询或账号凭据。
