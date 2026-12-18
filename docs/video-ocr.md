# 在私有图库里搜索视频文字

[手机搜索](preview/ocr-search.webp) · [手机播放](preview/ocr-mobile.webp) · [桌面播放](preview/ocr-player.webp) · [移动端接口](mobile.md)

当前有两种演示方式。GitHub Pages 使用固定标签和示例文字。在本机私人图库中，启用下面的插件后，服务会用 CPU 从视频画面识别文字。原视频不需要字幕轨。插件不读取示例标签。

## 用合成短片验证

在仓库根目录执行。已在 Linux、Node.js 24、Python 3.12、FFmpeg 7.1 上测试。需要系统安装包含 `ffprobe` 和 `fd` 输入协议的 FFmpeg，普通浏览和播放无需 Python 或 FFmpeg。Python 环境安装时需要联网获取软件包，模型随 RapidOCR 包提供。模型和环境不进入仓库。

~~~bash
npm ci
npm run build
ffmpeg -hide_banner -protocols | grep -w fd
python3 -m venv "$HOME/.venvs/onepic-ocr"
export ONEPIC_OCR_PYTHON="$HOME/.venvs/onepic-ocr/bin/python"
"$ONEPIC_OCR_PYTHON" -m pip install -r plugins/rapidocr/requirements.txt
npm test
export ONEPIC_MEDIA="$PWD/public/demo"
export ONEPIC_DATA="$HOME/.local/share/onepic-sample"
read -rs -p '设置本次访问密码（至少 12 字符） ' ONEPIC_PASSWORD
export ONEPIC_PASSWORD
npm start
~~~

此处 `public/demo` 只含仓库附带的合成样本。切换到个人素材时，另设仓库外的只读媒体目录和独立的数据目录。不要把个人文件复制进仓库或静态目录。

1. 打开终端显示的本机地址，输入密码。进入「处理任务」，找到 `2.mp4`，点击「识别文字」。也可以在视频详情里启动。
2. 看到「已完成」后，在搜索框输入「海边」，选「文字」。点开「江之电经过海边」应定位到第 8 秒。点击「落日下的渔船」应跳到第 12 秒。下图为同一段合成视频的本机识别实测，演示时重命名了文件。
3. 任务可以暂停和继续。暂停不清除已识别的文字。清除按钮会删除该视频的文字、预览图和进度，保留原视频。插件中心的「画面文字」控制当前浏览器中的检索、显示和新任务入口。「RapidOCR → 后台识别」控制服务端处理，关闭后暂停分配并保存进度。重新启用后，手动暂停的任务仍保持暂停。
4. 不设置 `ONEPIC_OCR_PYTHON` 启动服务即可禁用识别。已有索引保留在私有数据库中，此时不能通过 API 检索。若要清除，请在禁用前先删除索引。

![本机用 RapidOCR 搜索“海边”并跳转到第 8 秒](preview/ocr-player.webp)

## 数据和故障边界

- 仅处理手动选择的视频。一次处理一个文件。插件从服务继承已打开的只读文件描述符，通过 FFmpeg 读取采样画面。不会将图库密码、数据库凭据或目录路径放入插件命令行。仅支持受信任的本地插件，进程隔离不提供系统级文件或网络沙箱。高隐私部署还应限制服务用户权限和出站网络。
- 识别结果、采样时间和 JPEG 缩略图都属于敏感数据，存放于本机 SQLite。保护数据目录、日志和备份。清除是逻辑删除，无法清除用户已保存的副本或保证底层存储不可恢复。
- 每两秒采样一次。相邻且完全相同的整帧识别文本合并，跳转使用第一帧采样时间。模糊、小字、短暂内容会漏检。置信度来自识别模型，不能代表正确率。搜索按识别原文区分大小写，保留前导零和标点。
- 每帧结果和进度在同一事务中写入。重启后，首次登录并扫描时恢复意外中断的任务，手动暂停的任务继续等待。仅运行一个服务实例访问同一数据库。扫描会比较路径、设备号、文件编号、文件大小、修改时间与状态变更时间。删除或替换视频后请重新扫描。
- 目前接受有有效时长、最长 24 小时、FFmpeg 可读取的 MP4、MOV 和 WebM。服务按采样点重复定位，长片或远程挂载的吞吐尚未调优。若失败，先检查 Python 包、FFmpeg 的 fd 支持和视频可解码性，再点重试。成功识别的视频也需要浏览器支持其编码才能播放。
