# One Pic for Windows

[下载 Windows x64 安装包](https://github.com/qqxx6661/one-pic/releases/latest) · [相册与待整理](filing.md)

适用 64 位 Windows 10 2004 或更新版本，需要 Microsoft Edge WebView2 Runtime。安装包内置 .NET、本机服务和 FFmpeg，无需 Docker。使用当前 Windows 用户安装。程序尚未做商业代码签名，SmartScreen 可能拦截，请先核对发行页的 SHA256SUMS.txt 和来源。请勿关闭系统安全防护。

从 0.22.0 升级请先退出应用，备份并保留原应用数据目录。首次打开沿用原有目录、权限和相册。要启用新规则，进入「文件夹管理 → 添加文件夹」并选原范围，确认预览后生效。[逐目录管理和回退](folder-rollout.md)

1. 运行 `OnePic-Windows-x64-Setup.exe`。DirectML 默认不勾选，之后也可以在插件中心启用。关闭旧版后再升级。
2. 第一次打开时创建本地管理员。选择少量测试文件的目录。NTFS 上可写的目录默认读写，可以切换只读。请勿选择整个系统盘或应用数据目录。
3. 插件中心可以下载照片、视频共用的 SigLIP 模型，或手动选择离线目录。硬件加速优先尝试 DirectML，不支持时使用 CPU。是否加速取决于显卡、驱动与算子支持。Windows 文字识别依赖系统 OCR 语言包，优先尝试简体中文。HEIC 预览需要系统有相应解码器。请另行核对实际设备的播放兼容性。
4. 账号、目录记录、模型、缓存与数据库保存在 `%LOCALAPPDATA%\One Pic\Data`，WebView2 使用单独的用户数据目录。服务仅在窗口运行期间监听本机回环地址。资源监控主要反映本机服务，未计入完整浏览器窗口和全部辅助进程。
5. 忘记管理员密码时，在同一 Windows 登录账号下，从开始菜单打开「One Pic - Recovery」，使用十分钟内有效的一次性恢复码。请保护好本机系统账号。卸载前先备份应用数据，卸载程序不会清除个人图库。

## 构建与验证

流程见 [windows.yml](../.github/workflows/windows.yml)。Linux 使用 MinGW 从固定版本的 FFmpeg 和 zlib 源码构建受限解码器。Windows 使用 .NET 8、Node 24、WebView2 和 Inno Setup 6 打包。自动检查使用打包后的本机服务，覆盖本机凭据、账号、目录、图片和视频预览、移动与撤销。仍需在用户电脑验证安装向导、系统目录框、OCR 语言包和真实显卡。
