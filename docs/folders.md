# 添加目录和管理原件

[体验示例](https://qqxx6661.github.io/one-pic/#folders) · [桌面界面](preview/folder-desktop.webp) · [需求](requirements.md)

一个图库可以同时浏览多个目录。每个目录单独设置权限，默认选中只读。公开站使用两组示例内容，修改权限、移入回收站、恢复都只影响当前页面，刷新后重置。

**实况照片保护**　配对后的照片和视频都不能单独移入回收站，包括读写目录。有需要可关闭 [实况合并](nas.md#iphone-照片和实况照片) 后重新扫描，先核对两个原件再分别操作。未匹配的文件仍按原目录权限处理。

| 操作 | 只读 | 读写 |
| --- | --- | --- |
| 浏览、收藏、放进相册、搜索和本机文字识别 | 支持 | 支持 |
| 从原位置移走文件 | 禁止 | 确认后移入同一文件夹内的隐藏回收站 |
| 恢复原件 | 需要重新开启读写 | 可以，遇到同名文件时拒绝覆盖 |
| 永久删除 | 禁止 | 从回收站逐项再次确认 |
| 写入照片元数据、上传、改名 | 未实现 | 未实现 |

## 第一次使用

1. 在 NAS 或主机上准备已经挂载好的媒体目录。可把家庭共享目录在操作系统层设为只读，单独给相机目录写入权限。应用只访问服务端列出的路径，浏览器无法指定其他主机路径。
2. 使用下面的配置启动服务。在「图库设置 → 图库目录」选择待添加的目录，选「只读」或「读写」。后者需要额外勾选原件影响提示。可以随时回到这里调低权限。
3. 打开照片或视频的「详情」，选择「移入回收站」，核对目录和相对文件名再确认。其他应用会立即失去对原路径的访问。关联的识别任务、文字和命中预览一并清除。收藏与相册按挂载身份和路径关联。将文件恢复到同一挂载的原位置并重新扫描后，收藏与相册关系可重新显示。
4. 在「图库设置 → 回收站」恢复或永久删除。回收站不自动清空，移入时不会腾出文件占用的空间。恢复时若已有同名文件，先在文件管理器中整理冲突。切回只读后，回收站也受只读保护。

<p>
  <img src="preview/folder-edit.webp" width="30%" alt="添加目录时设置权限">
  <img src="preview/folder-confirm.webp" width="30%" alt="确认移走原件">
  <img src="preview/folder-restore.webp" width="30%" alt="恢复或永久删除">
</p>

## 用测试副本试用

在仓库根目录使用 Bash、Node.js 24 和 Linux。以下脚本只复制合成素材到新临时目录。关闭服务后请自行保管或清理临时目录。

~~~bash
npm ci
npm run build
trial=$(mktemp -d)
mkdir "$trial/archive" "$trial/camera"
cp public/demo/2.mp4 "$trial/archive/"
cp public/demo/0.webp "$trial/camera/"
export ONEPIC_DATA="$trial/state"
unset ONEPIC_MEDIA
export ONEPIC_MOUNTS="$(node -e '
  const root = process.argv[1]
  console.log(JSON.stringify([
    {name:"家人共享", path:root+"/archive"},
    {name:"旅行照片", path:root+"/camera", allowWrite:true}
  ]))
' "$trial")"
read -rs -p '请设置至少 12 字符的密码 ' ONEPIC_PASSWORD
export ONEPIC_PASSWORD
npm start
~~~

正式使用时，先备份原件和 SQLite 数据目录。把上面的目录换成自己在主机上授权的路径。示例配置如下。

~~~json
[
  {"name":"家人共享","path":"/mnt/archive"},
  {"name":"相机","path":"/mnt/camera","allowWrite":true}
]
~~~

- `ONEPIC_MOUNTS` 的值是 JSON 数组。名称应唯一，路径不能重复或互相包含。`allowWrite: true` 允许用户在图库中选择读写，仍需在页面明确启用。移除该选项并重启会撤销写权限。操作系统权限不足时应用无法扩大权限。
- 旧的 `ONEPIC_MEDIA` 仍会自动打开一个固定只读目录。两种入口不能同时使用。数据库及其日志需放在媒体目录之外，勿让多个服务进程共用数据库。升级前先备份，0.2 会迁移 0.1 的识别任务表。
- 使用其他图库管理的原件，建议先只读挂载。对方独占管理的上传目录、数据库和缓存目录不要挂载。可以参考 [Immich 外部图库的删除规则](https://docs.immich.app/FAQ/#how-are-deletions-handled-in-external-libraries)。One Pic 在只读模式下隐藏删除入口，并在服务端拒绝原件操作。

## 实现边界

- 读写模式已在 Linux 本地文件系统验证。依赖 `/proc/self/fd`、目录写权限、同一父目录内重命名及硬链接。移动前会在新的私有回收目录中测试硬链接。部分 SMB、NFS 和 NAS 配置可能拒绝这些操作。原件有多个硬链接时不允许移入回收站。实际 NAS、Windows 和 macOS 的写入行为尚未验证。
- 服务端根据目录和媒体 ID 查表，核对权限、真实路径、文件版本及操作确认。通过打开的目录句柄定位父目录，跳过隐藏目录和符号链接。扫描和写入在同一实例内按顺序执行。不要把读写目录开放给不受信任的本地用户，也不要让其他程序并发移动这些文件。
- 回收文件存储为原父目录下的 `.onepic-trash-<唯一编号>/original`，原路径记录在私有 SQLite 中。备份应包括隐藏文件和数据库。若挂载位置、设备号或目录标识变化，旧目录授权不会自动继承，回收记录可能无法自动关联。可从备份或隐藏目录人工找回。永久删除无法自动撤销，亦无法保证抹除快照、备份或底层存储残留。
