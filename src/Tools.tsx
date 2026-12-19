import { useState } from 'react'
import { LocalPlugins, type Inference } from './Inference'
import { ScanText, Images, Sparkles, Film, ShieldCheck, Plug } from 'lucide-react'
import { initialFeatures, showcase, type Feature, type Features, type Media } from './library'
import { Colab } from './Colab'
import type { Ocr } from './Ocr'

const capabilities = [
  {
    key: 'scenes',
    title: '视频分段',
    icon: Film,
    description: '提取视频中的代表画面，在播放器中按时间跳转。',
    color: 'violet',
  },
  {
    key: 'vision',
    title: '画面检索',
    icon: Images,
    description: '通过画面标签查找照片和视频片段。',
    color: 'blue',
  },
  {
    key: 'ocr',
    title: '画面文字',
    icon: ScanText,
    description: '按画面里的字幕原文搜索，显示命中时间。',
    color: 'green',
  },
  {
    key: 'summary',
    title: '视频总结',
    icon: Sparkles,
    description: '在视频详情中展示全片概述和章节信息。',
    color: 'orange',
  },
] as const

export function Switch({ on, set, label }: { on: boolean; set: () => void; label: string }) {
  return (
    <button
      aria-label={label}
      role="switch"
      aria-checked={on}
      onClick={set}
      className={'switch ' + (on ? 'on' : '')}
    >
      <span />
    </button>
  )
}
function ProcessingPlugins({ ocr, items }: { ocr?: Ocr; items?: Media[] }) {
  return (
    <>
      <h2>处理服务</h2>
      <div className="panel providers">
        {!showcase && ocr && (
          <details>
            <summary>
              <span className="symbol green">
                <ScanText size={21} />
              </span>
              <strong>RapidOCR</strong>
              <small>{ocr.status?.engine ? '已配置' : '未配置'}</small>
            </summary>
            <p>由图库所在设备的 CPU 识别中英文。每 2 秒抽取一帧，原文件留在该设备。</p>
            {ocr.status?.engine && (
              <div className="lineRow">
                <div>
                  <h3>后台识别</h3>
                  <p>关闭后保留进度和搜索结果。重新开启时，等待中的任务会继续。</p>
                </div>
                <Switch
                  label="后台识别"
                  on={!ocr.status.suspended}
                  set={() => void ocr.suspend(!ocr.status?.suspended)}
                />
              </div>
            )}
            {!ocr.status?.engine && (
              <p>
                {import.meta.env.MODE === 'nas'
                  ? '当前为轻量安装，未包含文字识别模型。原片可正常浏览和播放。'
                  : '安装 FFmpeg 和 RapidOCR 后，设置 ONEPIC_OCR_PYTHON 并重启图库服务。'}
              </p>
            )}
          </details>
        )}
        {import.meta.env.MODE !== 'nas' && <Colab items={items} />}
      </div>
    </>
  )
}

function OfflinePlugins({
  ai,
  ocr,
  show,
  toggle,
  tasks,
}: {
  ai: Inference
  ocr: Ocr
  show: boolean
  toggle: () => void
  tasks: () => void
}) {
  const active = !!ocr.status?.engine
  const [discard, setDiscard] = useState(false)
  return (
    <section className="tool">
      <div className="heading">
        <h1>插件中心</h1>
      </div>
      <p className="intro">官方离线插件随镜像提供，安装后对同一图库的所有设备生效。原件留在 NAS。</p>
      <h2>{active ? '已安装' : '可安装'}</h2>
      <article className="panel offlinePlugin">
        <div className="row">
          <div className="offlineTitle">
            <div className="symbol green">
              <ScanText size={22} />
            </div>
            <div>
              <h3>画面文字</h3>
              <small>照片与视频 · 简体中文、英文</small>
            </div>
          </div>
          <button
            className={active ? 'soft' : 'primary'}
            disabled={ocr.configuring}
            onClick={() => {
              void ocr.configure(active ? 'uninstall' : 'install', active && discard)
              setDiscard(false)
            }}
          >
            {ocr.configuring ? '处理中…' : active ? '卸载' : '安装插件'}
          </button>
        </div>
        <p>前往「任务中心」按文件夹或全库批量识别，也可以让新内容在扫描后自动排队。</p>
        <details>
          <summary>识别方式与资源占用</summary>
          <p>
            {ai.status?.enhanced
              ? '增强模式使用 PP-OCRv4，长边最多 2240 像素。'
              : '轻量模式使用 Tesseract，长边最多 1120 像素。'}
            在 NAS 上使用 CPU，与媒体预览共享资源。可在「任务中心 →
            资源监控」调节处理速度。照片识别一次，实况只读静态照片，视频每 2
            秒识别一帧。短暂、小字或复杂背景可能漏识或误识。卸载时默认保留进度和索引，重新安装会继续之前的任务。
          </p>
        </details>
        {active && (
          <>
            <label className="batchAuto uninstallOption">
              <input
                type="checkbox"
                disabled={ocr.configuring}
                checked={discard}
                onChange={(e) => setDiscard(e.target.checked)}
              />
              卸载时同时清除全库文字索引、命中小图和进度
            </label>
            <div className="lineRow">
              <div>
                <h3>显示识别结果</h3>
                <p>控制这台设备的文字搜索与识别入口。</p>
              </div>
              <Switch label="画面文字" on={show} set={toggle} />
            </div>
            <div className="lineRow">
              <div>
                <h3>后台识别</h3>
                <p>暂停整个图库的识别任务，已完成的内容仍可搜索。</p>
              </div>
              <Switch
                label="后台识别"
                on={!ocr.status?.suspended}
                set={() => void ocr.suspend(!ocr.status?.suspended)}
              />
            </div>
            <button className="primary" onClick={tasks}>
              前往任务中心
            </button>
          </>
        )}
        {ocr.problem && <p role="alert">{ocr.problem}</p>}
      </article>
      <LocalPlugins ai={ai} ocr={ocr} tasks={tasks} />
      <h2>规划中</h2>
      <div className="panel plannedPlugins">
        {capabilities
          .filter((c) => c.key !== 'ocr' && c.key !== 'vision')
          .map(({ title, icon: Icon, color, description }) => (
            <div key={title} className="lineRow">
              <div className={'symbol ' + color}>
                <Icon size={20} />
              </div>
              <div>
                <h3>{title}</h3>
                <p>{description}</p>
              </div>
              <small>暂不可安装</small>
            </div>
          ))}
      </div>
    </section>
  )
}

export function Plugins({
  ai,
  tasks,
  flags,
  items,
  toggle,
  ocr,
}: {
  ai: Inference
  tasks: () => void
  flags: Features
  items: Media[]
  toggle: (key: Feature) => void
  ocr?: Ocr
}) {
  if (!showcase && ocr && !ocr.status)
    return (
      <section className="tool">
        <h1>插件中心</h1>
        <p>{ocr.problem || '正在读取插件…'}</p>
      </section>
    )
  if (!showcase && ocr?.status?.bundled)
    return <OfflinePlugins ai={ai} ocr={ocr} show={flags.ocr} toggle={() => toggle('ocr')} tasks={tasks} />
  if (!showcase && ocr)
    return (
      <section className="tool">
        <div className="heading">
          <h1>插件中心</h1>
        </div>
        <h2>媒体分析</h2>
        <div className="pluginGrid">
          <article>
            <div className="row">
              <div className="symbol green">
                <ScanText size={23} />
              </div>
              {ocr.status?.engine && <Switch label="画面文字" on={flags.ocr} set={() => toggle('ocr')} />}
            </div>
            <h3>画面文字</h3>
            <p>
              {ocr.status?.engine
                ? '在视频详情或「任务中心」中启动识别。开关控制此浏览器的搜索和显示。正在进行的任务可单独暂停。'
                : '在下方配置识别服务后，就能搜索视频中的文字并跳转播放。'}
            </p>
            <small>
              {ocr.problem || (ocr.status?.engine ? (flags.ocr ? '已启用搜索' : '已隐藏结果') : '未配置')}
            </small>
          </article>
        </div>
        <ProcessingPlugins ocr={ocr} />
      </section>
    )
  return (
    <section className="tool">
      <div className="heading">
        <h1>插件中心</h1>
        <span className="subtle">
          已启用 {Object.values(flags).filter(Boolean).length} / {Object.keys(initialFeatures).length}
        </span>
      </div>
      <p className="intro">开关控制示例内容的搜索与展示，不会分析你的文件。</p>
      <h2>媒体分析</h2>
      <div className="pluginGrid">
        {capabilities.map(({ key, title, icon: Icon, description, color }) => (
          <article key={key}>
            <div className="row">
              <div className={'symbol ' + color}>
                <Icon size={23} />
              </div>
              <Switch label={title} on={flags[key]} set={() => toggle(key)} />
            </div>
            <h3>{title}</h3>
            <p>{description}</p>
            <small>
              {!flags[key]
                ? '已停用'
                : !flags.scenes && key !== 'scenes'
                  ? '视频功能等待分段开启'
                  : '示例已启用'}
            </small>
          </article>
        ))}
      </div>
      <ProcessingPlugins items={items} />
      <h2>媒体来源</h2>
      <div className="panel lineRow">
        <div className="symbol">
          <Plug />
        </div>
        <div>
          <h3>Immich</h3>
          <p>规划中的只读来源插件。核心图库可独立使用。</p>
        </div>
        <small>未接入</small>
      </div>
    </section>
  )
}

export function StorageNote({ disk }: { disk: boolean }) {
  return (
    <div className="note">
      <ShieldCheck size={19} />
      <span>
        {disk
          ? '当前图库为只读模式，原文件保持不变。'
          : '导入的媒体保存在此浏览器，不会上传。清除网站数据会移除这些副本，请保留原件。'}
      </span>
    </div>
  )
}
