# Android 和 iOS 接入计划

现阶段已有响应式 Web 页面、本机服务和视频文字 API。手机尺寸的浏览器测试覆盖文件夹选择、搜索、播放器、文字跳转和任务管理。尚无 Android 或 iOS 安装包，未完成真机验证。服务默认只接受回环地址。[NAS 轻量版](nas.md)可配置固定内网地址和 ONEPIC_ORIGIN，供手机浏览器在可信内网试用。日常使用建议通过独立的 HTTPS 主机名访问。

## 打开 App

优先展示同一局域网内主动发布的 One Pic 服务，保留手动输入网址和扫码连接。选择服务后登录，下次回到上次的图库。发现功能尚未启用，详见[局域网连接计划](platforms.md#局域网连接设想)。

## 实现顺序

1. **私网访问与认证**。0.13.0 已支持一次性登录码。后续实现可信 HTTPS 入口、按设备发放长期凭据与单独撤销。维持本机默认值。NAS 路径、插件密钥、GPU 凭据不交给手机。公网 Pages 不作为私人图库入口。
2. **只读客户端**。优先复用 TypeScript 数据类型和客户端逻辑，评估 React Native。Android 用 Media3，iOS 用 AVPlayer 验证 Range 播放、横竖屏、耳机中断和按毫秒定位。仅在 NAS 上保存 OCR、语义向量和摘要，手机按需请求命中与小图。NAS 0.7 已提供文件夹选择、小图、分页、HEIC 浏览、实况播放和跨设备收藏相册接口。还需真机验证长列表的内存回收和弱网重试。
3. **用户选择的照片与视频**。在 iOS 上需保留实况照片的原图与配对视频资源，避免转码时丢弃配对标识。先使用系统选择器进行前台上传，校验后去重，保留原件。后续再单独开启备份，处理系统权限收缩、断网与断点续传。Android 用 WorkManager，iOS 用后台 URLSession 配合系统允许的调度机会。iOS 不承诺常驻或即时备份。仅 Wi-Fi、仅充电与暂停均应可选。
4. **设备安全**。Android 用 Keystore 保护加密密钥，iOS 用 Keychain 保存凭据。设备锁定、退出或被撤销时清除本机派生缓存。将搜索原文和媒体地址排除在诊断日志外。

## 当前可复用的接口

以下为本机原型的接口约定。0.13.0 用 `GET /api/auth` 查询注册状态，按[本地账号指南](access-control.md)完成首次注册。用 `POST /api/login` 提交 JSON 的 `username` 及 `password` 或一次性 `code` 建立会话。临时密码需经 `POST /api/password` 提交 `current` 和 `password` 完成更换。网页随后用 `HEAD /api/media` 确认目录就绪，再调用分页接口。仅管理员可用旧版 `GET /api/media` 保留全量清单兼容能力。普通打开页面带 `X-OnePic-Catalog: cached` 请求头复用已有清单。只有管理员可以省略该请求头重新扫描、管理挂载和处理任务。普通账号仅能读取授权媒体和更新个人收藏。需要登录，失效返回 401。写操作与文字查询要求 `Content-Type: application/json`。客户端只使用服务返回的媒体 ID 和相对 URL。

| 方法和路径 | 返回值或效果 |
| --- | --- |
| HEAD /api/media | 验证清单或重新扫描，不返回清单正文，X-OnePic-Videos 提供独立视频总数，X-OnePic-Scan 返回最近一次扫描的 JSON 统计 |
| POST /api/v1/media/query | 读取筛选后的一页媒体。返回 items、total、videos 和 nextCursor |
| GET /api/v1/collections | 返回 revision 和 albums，每本相册只含 id 与 name |
| POST /api/v1/collections | 更新单项收藏或相册，成功后返回最新 revision、albums 和 changed。修改单项时另返回 item |
| GET /api/v1/folders | 返回映射名称、权限上限、模式、revision、已选 selection 和回收项。无法访问的已选目录标记 unavailable |
| POST /api/v1/folders/{id}/browse | 发送 `{}` 打开根目录，发送 relative 进入子目录，同层继续传 after 翻页。返回 current、entries 和 after。仅可选项有 token |
| POST /api/v1/folders/{id} | 发送最新 revision、previous、mode 和 selection。每项原样使用 relative 和 token。mode 为 ro 或 rw，清空时传 null。缩小范围需 confirmRemove，开启读写需 confirmWrite。成功返回 204，409 时重新获取映射和目录 |
| POST /api/v1/media/{id}/trash | 提交媒体 version 和 confirm 值 trash，移入回收站 |
| POST /api/v1/trash/{id}/restore 或 purge | 提交与动作一致的 confirm，恢复或永久删除 |
| POST /api/v1/plugins/ocr/install | 仅随镜像提供的插件支持。action 和 confirm 同为 install 或 uninstall。卸载保留进度，但停止识别及搜索 |
| POST /api/v1/plugins/ocr | 用布尔值 suspended 暂停或恢复图库后台识别 |
| GET /api/v1/resources | 返回 host、container、disk、workers、uptime、startedAt 等，CPU 比例以 1 为 100%，容量单位为字节。只在资源页可见时刷新。workload 含 mode、state、slots、active、peak、waiting 及毫秒单位的 scanMs、previewMs、ocrMs |
| POST /api/v1/resources | 提交 `{"mode":"auto"}` 自动调节或 `{"mode":"eco"}` 低占用，立即应用于整座图库并持久化。返回更新后的资源报告 |
| POST /api/v1/ocr/status | 发送 ids 数组，最多 256 个媒体 ID。返回对应 jobs、全库状态计数 counts、当前进度 current、全局设置 policy 和优先批次 priority（管理员） |
| POST /api/v1/ocr/batch | 先传 action 为 plan 预估 count。scope 为 all 或含 mount、relative、token 的目录对象，kind 为 all、photo 或 video。start 返回 added。可传 priority 为 true 在本插件内优先处理当前范围。旧版 auto 为 true 或 disableAuto 已停用 |
| POST /api/v1/priority | 管理员传 `{"action":"automatic","enabled":true}` 设置扫描时自动入队。传 `{"action":"order","order":["onepic.video","onepic.ocr","onepic.vision","onepic.duplicates"]}` 按高到低保存完整顺序，包含未安装插件。传 top 或 normal 及 id 调整插件内的加急批次。刷新 ocr/status 读取 policy |
| POST /api/v1/tasks/failures | 管理员传 plugin 和 action。list 支持 offset，每页 10 条，返回 items 与 more。retry 还需文件 id，retryAll 重试该插件全部失败项 |
| POST /api/v1/duplicates/batch | 管理员按照片范围 plan、start、clear 或 rebuild。通过 /api/v1/inference 的 target 为 duplicates 管理安装和暂停，无需推理服务 |
| POST /api/v1/duplicates/groups | 管理员传 kind 为 exact 或 similar，page 是从 0 开始的组号，offset 为组内偏移，每页最多 8 张 |
| GET /api/v1/ocr | bundled 标记可安装插件，photos 标记照片支持。未启用时 engine 为空。启用后返回采样间隔和任务 |
| POST /api/v1/ocr/{id} | 识别一张照片或一段视频，或从断点继续。重复启动不创建第二份任务 |
| POST /api/v1/ocr/{id}/pause | 暂停运行或等待中的任务 |
| DELETE /api/v1/ocr/{id} | 清除任务和该项的文字、预览图，保留原件 |
| POST /api/v1/search/ocr | 按原文子串查找，响应包含 hits 和 nextOffset |
| GET /api/v1/ocr/{id}/{atMs}.jpg | 读取受会话保护的命中缩略图 |
| GET /api/v1/previews/{id}/{version}.jpg | 按目录返回的 poster 取小图。视频可从 X-OnePic-Duration 读取秒数。暂停且未缓存时为 204，解码失败为 422，队列繁忙为 503。列表不得自动改读原片 |
| GET /api/v1/display/{id}/{version}.jpg | 按 display 加载 HEIC/HEIF 浏览版。下载仍用 url |
| GET /api/v1/motion/{id}/{version}.mp4 | 用户点播放后，优先读 live.url，原片无法播放时再请求 live.fallback。用视频 ID 和版本。兼容版最长 6 秒 |
| GET /api/v1/previews | 读取预览数、缓存文件字节数、磁盘上限、暂停状态与队列长度 |
| POST /api/v1/previews | action 取 auto、demand、pause、resume 或 clear。清空会关闭自动生成。清空另需布尔值 confirm 为 true |
| GET /api/file/{id} | 按需读取原件，支持单个 HTTP 字节范围 |

**目录翻页**　首次发送 `{}` 获取最近 120 项。可选参数包括 `limit`（1–120）、`video`（只看视频）、`oldest`（最早在前）和 `query`（不超过 256 个字符的文件名关键词）。`ids` 限定指定媒体 ID，单次最多 16,384 个，设 `exclude: true` 可排除这批 ID。下次保持筛选条件并将响应的 nextCursor 作为 `cursor` 提交。nextCursor 为 null 表示结束。409 表示原游标已失效，应丢弃已加载列表并重查。查询条件不放进网址。

**时间轴**　发送 `timeline: true` 在首页取得全量月份和计数 months。跳转时另传 YYYY-MM 格式的 startMonth，沿当前排序方向读取，以后翻页保留该参数。total 和 videos 仍按完整筛选范围计算。任务查询可传 ocr 为 complete 或 unfinished，由服务端筛选。

**筛选与相册**　日期用 `from` 和 `to` 指定，可只传一端，按 YYYY-MM-DD 包含首尾两天。`mount` 取挂载目录 ID。`kind` 可为 photo、video 或 live。照片包含实况，视频仅含独立视频。使用 kind 时省略旧版 video 标志。`collection` 为 favorites 或相册 ID，不与 ids 混用。返回的单项媒体带可选的 collections 数组，缺省代表未加入任何集合。客户端不要拼装绝对文件路径。

向 `/api/v1/collections` 发送 JSON，按下表选取字段。集合变更后，其他设备在重新打开、恢复前台或刷新时获取新状态。

| action | 字段 |
| --- | --- |
| set | album 填 favorites 或相册 ID，media 与 version 来自当前媒体，selected 为布尔值 |
| create | name 必填，创建并添加时另传 media 与 version |
| rename | album、name 和 revision |
| delete | album、revision 和字符串 confirm 为 delete。仅删除相册记录 |
| merge | confirm 为 merge，favorites 为旧媒体 ID 数组，albums 为包含 name 和 ids 的对象数组。返回 stats 中的 added、created、skipped |

响应 409 时重读状态并核对名称或版本，不自动重试删除。导入按同名合并，单批最多 16,384 条成员记录。最多 500 本相册，每个名称最长 50 个 UTF-16 代码单元。

**视频文字**　全库查询可传 `includeMedia: true` 随命中一起获取去重后的 media 数组，按 mediaId 关联。查找可传 `{"query":"海边","limit":30,"offset":0}`。指定 `mediaId` 后可用空 query 获取单个视频的文字列表。limit 上限 100。用 nextOffset 读取下一页，为 null 时结束。任务运行期间结果可能增加，刷新应从第一页重新查询。

每条命中包含 mediaId、atMs、lastMs、text、confidence 和 preview。atMs 是第一次观察到这段文字的采样时刻，lastMs 是最后一次连续观察到它的采样时刻。两者单位均为毫秒。播放器定位使用 atMs。任务状态有 queued、running、paused、failed、complete，done 是成功处理的采样帧数。完成采样不保证识别了每一帧。

## 真机验收

- 用仓库样例运行 CPU 识别。两端搜“海边”都应在同一视频中命中 8000 毫秒，并可跳转 12000 毫秒。切换到后台再恢复，确认不会重建任务。
- 慢网首屏仅取小图，进入详情再收原片。弱网重试、过期凭据、设备被撤销与原件删除分别验证，拒绝继续取旧缩略图。
- 设备断连期间 NAS 可独立完成分析。家庭 GPU 离线时，客户端仍可浏览和使用已有索引。
