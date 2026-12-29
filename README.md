# One Pic

一个面向个人 NAS 的私有图库。目标是在没有 GPU 和外部服务时也能浏览照片、播放视频。需要时再安装插件，按画面或文字找到视频里的具体时刻，读到能跳回原片的全片总结。

**0.27.3**　[插件中心](https://qqxx6661.github.io/one-pic/?v=0.27.3#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.27.3#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

大图库与高并发浏览性能优化：「文件夹管理」封面与「人物」头像统一接入 `Poster` 视口懒加载与 3 并发上限（切页立即中止未完成请求，始终预留浏览器连接给图库/目录接口）；修复海量后台 AI 队列反超饿死前台缩略图的调度优先级倒挂（前台缩略图优先于后台 AI，每连续 6 张才让出 1 个公平槽位）；`prepare(true)` 解除读锁排队，服务启动后自动后台预热扫描，跳过无旧版相册时的冗余联表查询。

**0.27.2**　[插件中心](https://qqxx6661.github.io/one-pic/?v=0.27.2#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.27.2#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

优化批量导入并发与嵌套子目录相册命名：`directories` 与 `previewFolders` 读接口解除对全局写锁的排队等待，进入后台导入队列的来源与子目录提前打标「导入中」并防重锁定；嵌套子文件夹生成相册时默认命名为「外层目录 - 子目录」（支持多级，上限放宽至 100 字），启动时自动将此前裸子目录名的嵌套相册升级为带父目录前缀的名称。

**0.27.1**　[插件中心](https://qqxx6661.github.io/one-pic/?v=0.27.1#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.27.1#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

批量导入文件夹升级为服务端后台队列：一次提交几十个来源或子目录后立即返回，后台逐个扫描提交，刷新页面或切换浏览均不会中断，且绝不修改磁盘原件；「文件夹管理」顶部实时展示进度条、已完成/总计、当前扫描目录、已新增相册与影像计数，并支持安全停止后续导入。

**0.27.0**　[插件中心](https://qqxx6661.github.io/one-pic/?v=0.27.0#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.27.0#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

新增纯 CPU 本地「人脸识别」插件与「添加文件夹」交互升级：`onepic-ai` 推理容器内置 MIT 许可 YuNet 与 Apache 2.0 许可 SFace 离线模型（无需 GPU、不外发原片，空闲自动释放内存），支持照片人脸检测、保守增量聚类、独立「人物」页、头像实时裁切、命名/合并/拆分/隐藏及账号级权限隔离，并在照片详情直达人物照片。「添加文件夹」移除列表外层冗余的「选择子目录」文字，无子目录的挂载直达确认，有子目录的挂载点进后支持逐级浏览与批量勾选子目录，并支持多来源搜索与批量添加。

**0.26.0**　[插件中心](https://qqxx6661.github.io/one-pic/?v=0.26.0#plugins) · [资源监控](https://qqxx6661.github.io/one-pic/?v=0.26.0#resources) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

精简插件交互并将缩略图升级为内置核心能力：各插件展开后默认面向「整个图库」，主操作栏仅保留「补齐未处理」「暂停/恢复队列」「重新索引全部」及失败重试，按文件夹范围、媒体类型、清理索引和单条文件列表统一折叠至「高级选项」；将「缩略图」移出插件中心避免误卸载影响浏览体验，缓存设置（空闲自动生成、暂停/恢复、清空缓存）移至「资源监控 → 缩略图缓存（核心内置）」。

**0.25.0**　[查重与插件中心](https://qqxx6661.github.io/one-pic/?v=0.25.0#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.25.0#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

架构与存储深度重构：静态照片文字识别不再在主库重复存 JPEG 缩略图，并新增独立的无 BLOB 预归一化搜索索引表 `ocr_search`（升级时自动回收旧库冗余照片 OCR 缩略图，大幅压缩 `library.sqlite` 体积与检索 I/O）。服务端将 `server/main.mjs` 拆分为鉴权、媒体/文件、插件与 HTTP 基础设施四个独立路由模块；前端从 `src/main.tsx` 拆出 `GalleryGrid`、`AlbumsView`、`SearchView`、`Tile` 与 `Modal` 模块，降低大网格重渲染开销。

**0.24.1**　[查重与插件中心](https://qqxx6661.github.io/one-pic/?v=0.24.1#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.24.1#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

修复 NAS 实测发现的插件任务失败：分离增强文字识别的模型冷启动与推理计时、放宽单核密集文字超时上限并准确归类超时；修复音频略长于视频的 MP4 在尾帧采样时误报解码失败。按完整分组计算实况查重状态并拆开静态/视频一致判定；在上传页补充历史库覆盖度与按目录补算入口，在相册「编辑设置」透出共享目录保护状态与直达入口；优化语义检索零拷贝向量读取与前端网格渲染。

**0.24.0**　[查重与插件中心](https://qqxx6661.github.io/one-pic/?v=0.24.0#plugins) · [文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.24.0#folders) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

上传去重现已联动历史扫描图库（按空间与权限隔离，跨相册保留归档意图，并分离文件摘要与视觉解码状态）。查重界面显式展示已检测、未加入、排队中与失败覆盖，区分画面完全一致与视觉相似，并标注实况照片整套一致或视频差异。改进相似候选的对称对比度判定与亮度分桶索引，新增「共享目录保护（仅标记）」以防与外部图库共用目录时误移动或移入回收站。

**0.23.2**　[文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.23.2#folders) · [试用待整理](https://qqxx6661.github.io/one-pic/?v=0.23.2#inbox) · [GitHub Release](https://github.com/qqxx6661/one-pic/releases/latest) · [Mac](docs/mac.md) · [Windows](docs/windows.md) · [NAS 升级](docs/nas.md#从-github-拉取和升级)

修复旧版相册锁住整个目录的问题。已删除旧相册的目录在扫描后自动恢复。管理员可以按文件夹解除仍存在的旧关联，把本层影像转为待整理，保留原件、收藏和识别索引。[查看升级步骤](docs/folder-rollout.md)

**0.23.1**　Docker、Windows 和 macOS 的[旧挂载](docs/folder-rollout.md)会自动进入文件夹列表。未归档目录可以直接关联完整相册。普通账号的共享范围统一在「文件夹管理 → 访问权限」设置。[插件中心](https://qqxx6661.github.io/one-pic/?v=0.23.2#plugins)显示当前并行上限、优先级和任务状态。离线[人物分组](docs/local-faces.md)处于模型评估阶段。

**0.22.0**　[统一目录相册](docs/filing.md)支持按账号建立图库、分块上传、滑动和键盘整理。更换相册会移动磁盘原件，来源和目标都需要读写权限。旧版相册升级时不自动搬动原件。桌面端可一键下载本机模型，按需启用硬件加速。

**0.21.0**　[文件夹管理](https://qqxx6661.github.io/one-pic/?v=0.23.2#folders)可以从多个映射中追加子目录，已选范围和权限保持不变。桌面浏览器本机模式可只读关联电脑上的文件夹。[资源监控](https://qqxx6661.github.io/one-pic/?v=0.23.2#resources)内置最近约十分钟的曲线，重启后重新采集。[从 0.20 升级](docs/nas.md#从-github-拉取和升级) · [客户端与安装方式](docs/platforms.md)

**0.20.0**　[视频时间轴](https://qqxx6661.github.io/one-pic/?v=0.23.2#video)合并镜头、画面文字和检索标签。可选的[视频智能分段插件](docs/video-scenes.md)在主容器使用 CPU 检测切换，按需读取代表画面。[从 0.19 升级](docs/nas.md#从-github-拉取和升级) · [H5 与跨平台规划](docs/platforms.md)

**0.19.0**　桌面端可切换[图标侧栏](https://qqxx6661.github.io/one-pic/?v=0.23.2&nav=icons)。在[插件中心](docs/navigation.md)展开插件即可管理任务、查看结果和修改设置。「资源监控」按插件对齐 CPU、内存和存储用量。[从 0.18 升级](docs/nas.md#从-github-拉取和升级)

**0.18.1**　桌面端恢复常驻左侧导航。图库、相册和查看器共用日间、夜间与跟随系统三种外观。支持相册封面、影集轮播、查看器胶片条与[从照片直达查重分组](docs/photo-comparison.md#从单张照片进入)。[从 0.18.0 升级](docs/nas.md#从-github-拉取和升级)

**0.17.0**　[照片和视频详情](docs/navigation.md#照片和视频详情)按插件显示识别文字、候选画面标签和重复或相似的照片。点击视频文字或标签可定位到对应时刻。[从 0.16 升级](docs/nas.md#从-github-拉取和升级)

**0.16.0**　[任务中心](docs/queue.md)显示处理速度、预计剩余时间和失败原因，可单项或批量重试。[资源监控](docs/maintenance.md)拆分照片和视频检索用量。新增可选的[重复与相似照片](docs/photo-comparison.md)插件，使用本地 CPU 比对照片，保留所有原件。[从 0.15 升级](docs/nas.md#从-github-拉取和升级)

**0.15.0**　[任务中心与同步进度](docs/queue.md)统一展示总数、已完成、待处理和失败。扫描新增内容默认全库入队，可调整插件顺序，为插件里的某个文件夹加急。[从 0.14 升级](docs/nas.md#从-github-拉取和升级)

**0.14.0**　[我的账号、插件和任务中心、资源监控](docs/navigation.md)重新整理。展开插件行即可配置，任务中心能区分手动暂停与等待资源，支持一次恢复多个暂停队列。[从 0.13.x 升级](docs/nas.md#从-github-拉取和升级)

**0.13.1**　注册、修改和重置密码时，最低长度调整为 8 个字符。已有账号可继续使用原密码。[从 0.13.0 升级](docs/nas.md#从-github-拉取和升级)

**0.13.0**　[本地账号和文件夹授权](docs/access-control.md)支持首次注册、普通账号、跨设备登录及 NAS 本地找回密码。新增[同步状态、优先队列与视频画面检索](docs/queue.md)，可按文件夹加急照片、视频或文字任务。

**0.12.0**　[后台维护与验收](docs/maintenance.md)包含定时增量扫描、自动建立画面索引、按文件夹清理与重建、磁盘余量保护、推理断线恢复和搜索过滤。左侧新增独立的「资源监控」和「文件夹管理」。全局处理支持低占用、自动调节和全速。缩略图可单独安装或卸载。0.12 仍使用单个共享图库密码。

**图库功能**　可交互的中文 Web 原型，包含图库、视频详情、搜索、相册、收藏、插件中心和资源监控。支持浏览器本地导入和多目录私人图库。可单独选择只读或读写，使用回收站恢复原件。图库和相册默认混排照片和视频，支持通过右侧年月时间轴跳转。NAS 可在插件中心安装离线「画面文字」，搜索已识别的照片和视频，点视频结果可直接跳到对应时间。

[在线演示](https://qqxx6661.github.io/one-pic/) · [目录与回收站](https://qqxx6661.github.io/one-pic/#folders) · [插件与任务](https://qqxx6661.github.io/one-pic/?v=0.23.2#plugins) · [查看截图](docs/preview.md) · [本机视频文字识别](docs/video-ocr.md)

## 在 NAS 上运行 0.23.2

[威联通 TS-464C 安装与实测](docs/nas.md) · [Docker Compose 配置](compose.yaml)

**公开镜像**　`docker pull ghcr.io/qqxx6661/one-pic:0.23.2`。支持 Linux x86-64，无需登录。已有 NAS 应用请按[更新说明](docs/nas.md#从-github-拉取和升级)替换镜像并重建 One Pic，保留原数据和媒体挂载。0.12 升级后需[创建唯一的超级管理员](docs/access-control.md#已经在用-012-时)。

**可选的本地 AI**　[启用中英文增强文字识别及照片、视频画面检索](docs/inference.md)。可在「资源监控」查看各插件的 CPU、内存、临时文件和索引大小。基础安装仍可独立运行。增强功能另需 [Compose 扩展配置](compose.ai.yaml)。

**选择文件夹**　把照片父目录只读映射到容器的 `/photos`。使用新版模板启动后，登录 NAS 网页，打开「文件夹管理 → 添加文件夹」，选择「完整相册」和对应的映射或子目录，核对预览后确认。首次保存前不会扫描新映射中的原片。[查看示例和升级说明](docs/folders.md#在-nas-上选择文件夹)

为 8 GB 内存且同时运行其他服务的 NAS 提供单容器轻量版。默认只读挂载原片，使用独立的本地 SQLite 目录，新模板的 Docker 上限为 2 核和 768 MiB，可按设备调整。升级镜像会沿用原容器限额，详见[升级说明](docs/nas.md#处理速度)。私人图库首批读取 120 个条目，可按日期、挂载目录和媒体类型筛选。文件名搜索、视频和收藏筛选覆盖整个已扫描目录。点击「显示更多」或在详情页浏览到下一批时再读取后续条目。浏览器可直接播放兼容视频。镜像内置 FFmpeg 和支持 HEIC 的 libvips，浏览时按需生成照片小图与视频静态封面，根据整机负载、可用内存和容器限额动态调整扫描、解码和离线文字识别速度。可在「资源监控」切换低占用、自动调节和全速模式。预览缓存独立于原件，默认磁盘上限 256 MiB，可在「插件中心 → 缩略图」开启空闲时自动生成，也可暂停或清空。「插件中心」支持按文件夹批量识别、自动加入扫描到的新内容。「资源监控」显示容器、宿主机和数据卷负载。镜像包含可选的轻量中英文 OCR 资源，不含示例媒体。先用少量样本测试，避免直接挂载整个 Immich 数据目录。

## 运行示例

使用 Node.js 24 和 npm。前端采用 React、TypeScript 与 Vite，服务端只使用 Node 内置模块。

~~~sh
npm ci
npm run build
npm test
npm start
~~~

用本机浏览器访问终端显示的地址。默认只监听 127.0.0.1，端口为 4173。前端开发用 `npm run dev`。离线演示先构建再运行 `npm run preview:offline`，产物为 `dist/one-pic.html`，内含全部示例媒体。下载后用现代桌面浏览器打开。浏览器对直接打开本地文件时的存储支持可能不同。

- 搜索“海边”，切换到“文字”，点击“江之电经过海边”从第 8 秒开始播放。右侧可切换章节。
- 在「插件中心 → 画面文字 → 插件设置」切换「显示识别结果」，观察搜索结果的变化。插件展开后展示视频进度，支持暂停、继续和按完成状态筛选。本机无挂载模式使用简化的示例队列。
- 示例媒体为两组 AI 生成的虚构旅行相册，共 14 张照片和 4 条配有字幕的照片短片。常规图库页的标签、OCR 命中、章节和摘要均为预设数据。插件中心单独展示模型实测结果。浏览器导入仅支持文件名搜索。真实文字识别需要在私人图库中手动启动。Google Colab 实验仅处理公开样本。尚未接入家庭 GPU 或 Immich。
- 无挂载目录的本机模式下，在 Chrome 或 Edge 进入[文件夹管理](docs/folders.md#在电脑上关联本机文件夹)可直接读取所选目录，重新打开后需点「连接」。“导入”仅向当前浏览器 IndexedDB 写入副本。此模式的收藏、相册与开关保存在当前浏览器。清理浏览器数据会移除这些记录。点击头像可隐藏示例。请自行备份原件。

## 本地设计预览

使用与公开示例相同的构建依赖，执行 `npm run design` 生成 `dist-design/one-pic.html`。此文件包含三套可交互的方案、日夜主题和模型实测快照。[查看设计依据与实测范围](docs/design-preview.md)。

## 公开示例站

[打开 One Pic 0.23 演示](https://qqxx6661.github.io/one-pic/) · [相册](https://qqxx6661.github.io/one-pic/#albums) · [照片详情](https://qqxx6661.github.io/one-pic/#photo) · [视频详情](https://qqxx6661.github.io/one-pic/#video) · [视频检索任务](https://qqxx6661.github.io/one-pic/?v=0.23.2#video-index) · [失败重试](https://qqxx6661.github.io/one-pic/#failures) · [照片查重](https://qqxx6661.github.io/one-pic/#duplicates) · [资源监控](https://qqxx6661.github.io/one-pic/#resources) · [插件中心](https://qqxx6661.github.io/one-pic/#plugins)

GitHub Pages 使用与 NAS 版相同的详情、任务和资源界面。照片示例取自已校验的列车视频，带有中文字幕。照片和视频详情展示增强 OCR 与画面标签的 CPU 实测快照。分段时间点经过合成短片实测，小图从对应帧提取。视频定位需要站点支持 HTTP Range。示例额外展示 2 份原片副本和 2 张缩小版本，预先开启分段和查重。可试用暂停、排序、文件夹加急、单项或批量重试、按时间和文件夹筛选、插件安装卸载和示例账号授权。处理进度和资源曲线是模拟数据，搜索按实测文字、候选标签、地点与文件名匹配，不运行实时推理。公开站不访问 NAS，不需要真实账号或密码，刷新即可重置。NAS 上的分段与查重按需安装。

运行 `npm run build:demo` 生成独立的 `dist-demo/`，需要 ImageMagick 7 的 `magick` 命令和带 libwebp 的 FFmpeg。站点使用相对路径，支持域名根目录和 GitHub Pages 项目子目录。仅发布这个目录。它不包含服务端、项目文档或数据库，禁用文件导入、浏览器存储和 API 请求。搜索及收藏状态在刷新后重置。

构建会根据 `scripts/demo.sha256` 校验合成素材，首页使用小尺寸缩略图。更换示例时先核对公开授权和元数据，再更新校验值。不要用私人照片做示例。

### 正式发布

本项目每个正式版本都更新公开演示和 Docker 镜像。维护者使用 Python 3.9+、已登录的 GitHub CLI、Git 和上述构建工具，在干净工作区提交新版本后执行 `npm run release`。命令会预先构建示例，推送当前提交到 `feat/gallery-prototype`，等待 GitHub Actions 测试并发布 GHCR 主镜像、同版 AI 镜像和 `latest`。匿名校验镜像版本、提交和标签通过后，用同一份代码更新 `gh-pages` 并核对线上页面。两种 Mac 包和 Windows 安装包通过验收后，脚本把同一个提交推到 `ci/release-assets`，由 GitHub Actions 为对应提交打版本标签，发布安装包、校验文件和解码器源码。该命令不会连接或升级 NAS。

如果镜像已发布但 Pages 更新中断，可在同一提交重新执行。遇到 GitHub 构建机容量问题时，只需在对应任务中重跑失败项，然后在原提交重试发布命令。执行 `npm run release -- --check` 可只读核对镜像、演示站、版本标签和附件。仅推送发布分支会遗漏演示站与正式下载页。

### 单独更新演示

使用 GitHub Pages 时，在已配置好 `origin` 的仓库中运行 `npm run publish:demo`（需要 POSIX shell 和 Git）。它会重新构建，仅推送静态文件到独立的 `gh-pages` 分支，保留已配置的 CNAME。首次在仓库 Settings → Pages 中选择 **Deploy from a branch**、`gh-pages`、`/ (root)`，保存。仅调整演示内容时可以单独执行此命令。

个人私有仓库需 GitHub Pro 才能使用 Pages，生成的站点可公开访问。也可将 `dist-demo/` 单独部署到其他静态托管服务。私人图库和演示站应使用独立的域名或子域名。

## 设置图库目录

[添加多个目录、配置权限和恢复原件](docs/folders.md)提供可直接运行的合成素材试用脚本。使用 `ONEPIC_MOUNTS` 在服务端列出允许的目录，并为需要管理原件的目录指定 `allowWrite: true`。登录后在「文件夹管理」中选择每个映射下的子目录。权限按映射设置。

默认只读。读写模式仅在 Linux 开放，删除会移动真实原件，其他应用也将无法从原位置打开。回收站保留原件，永久删除需再次确认。请先备份，并从测试副本开始。

### 兼容原有单目录只读配置

构建后可在 Bash 中设置环境变量。把目录替换成自己授权的只读媒体目录。首次注册请按[本地账号指南](docs/access-control.md)操作。建议以对媒体无写权限的非特权账户运行。

~~~bash
export ONEPIC_MEDIA="/path/to/media"
unset ONEPIC_PASSWORD ONEPIC_PASSWORD_FILE
npm start
~~~

首次启动从 `.onepic/setup-code.txt` 读取初始化码，在网页创建超级管理员。已有图库请参考[升级和找回密码](docs/access-control.md)。SQLite 数据库默认位于工作目录的 `.onepic/`，包含账号校验值、文件路径和索引。可用 `ONEPIC_DATA` 指向单独的私有本地磁盘目录，不要放在公开静态目录或媒体库里。会话存于内存，8 小时后或服务重启时失效。收藏和相册存入服务端数据库，收藏按账号隔离。升级前请备份完整数据目录。

私人图库支持 HEIC、HEIF、JPEG、PNG、WebP、GIF、AVIF、MP4、WebM 和 MOV。时间线优先采用拍摄地日期，缺失时使用文件修改时间。扫描跳过隐藏项与符号链接，复用未变化文件的元数据。iPhone 实况照片可在一个条目中浏览照片、播放动态画面和分别下载原件。详见 [iPhone 导出和配对规则](docs/nas.md#iphone-照片和实况照片)。

普通视频直接播放，具体能否播放取决于浏览器解码支持。首次访问和手动刷新会遍历目录。服务重启前，网页会复用上次的目录清单。外部工具修改文件后可点「重新扫描」，或在「文件夹管理」启用定时扫描。NAS 容器默认用小图浏览，HEIC 详情按需生成浏览版。普通 Node 安装默认直接读取原件。在 Linux 上可选装支持 fd 协议的 FFmpeg 7.1 或更新版本，以及带 HEIF 和 HEVC 解码器的 vipsthumbnail，设置 `ONEPIC_PREVIEWS=1` 后重启启用同一套预览功能。超大目录和高码率播放有待进一步优化。请先用少量测试素材验证，切勿将开发服务或当前 HTTP 服务直接暴露到公网。

## 可选插件与客户端

[查看视频实验结果](https://qqxx6661.github.io/one-pic/#colab) · [在 Colab 打开实验](https://colab.research.google.com/github/qqxx6661/one-pic/blob/ac85d0c59c2bb396b47c98005c8a0096e889951b/plugins/colab/one_pic.ipynb) · [使用说明](docs/colab.md)

Google Colab 实验已暂停推进。原有示例保留在演示版的「GPU 加速」中。只使用四段公开短片，支持文字定位、中文图文匹配和带时间点的视觉概述。示例站内的实测报告来自 GitHub Actions 的 CPU 环境。查看报告无需申请 GPU。主动在 Colab 执行可能消耗计算单元。

在 Linux 上按[视频文字识别说明](docs/video-ocr.md)安装 RapidOCR 和 FFmpeg 后，进入「插件中心」或视频详情选择要识别的视频。默认不安装识别模型，不自动扫描视频内容。浏览器关闭后，服务继续已启动的任务。

[Android 和 iOS 接入计划](docs/mobile.md)记录了已实现的接口和待验证的真机能力。

## 从这里开始

| 文档 | 解决的问题 |
| --- | --- |
| [产品需求与验收](docs/requirements.md) | 哪些功能必须离线工作，怎样区分漏检与没有结果 |
| [核心架构与插件协议](docs/architecture.md) | 怎样独立替换抽帧、检索、总结或 Immich 适配器 |
| [GPU 选型与隐私边界](docs/gpu-and-privacy.md) | RTX 4060 如何起步，什么内容允许到另一台电脑或 Colab |
| [首轮验证计划](docs/validation.md) | 怎样复测显存、索引覆盖、断点恢复与撤权 |

私人图库目前仅支持本机处理。Colab 实验与私人任务队列分开。设备连接、模型和资源限制留在插件设置中。队列已完成模拟断线与续跑测试。家庭显卡配对和自动领取任务尚未实现。

计划将核心和官方基础插件免费开源，支持社区插件与用户自备算力。正式许可证、商标及分发方案尚未确定。请勿将私人媒体、真实识别结果、凭据、模型权重或数据库提交到 Git。
