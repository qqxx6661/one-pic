import { useState, useEffect } from 'react'
import { EnhancedText, VisionPlugin, type Inference } from './Inference'
import { Activity, ScanText, Images, Sparkles, Film, ShieldCheck, Plug } from 'lucide-react'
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

function TextPlugin({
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
          在 NAS 上使用
          CPU，与媒体预览共享资源。可在「资源监控」调节处理速度。照片识别一次，实况只读静态照片，视频每 2
          秒识别一帧。短暂、小字或复杂背景可能漏识或误识。卸载时默认保留进度和索引，重新安装会继续之前的任务。
        </p>
      </details>
      {active && (
        <>
          <EnhancedText ai={ai} />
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
  )
}

type Utilities = { thumbnails?: boolean; trends: boolean }
type OfflineProps = {
  findPlugin: boolean
  ai: Inference
  ocr: Ocr
  tasks: () => void
  monitor: () => void
  show: boolean
  toggle: () => void
}
function OfflinePlugins(props: OfflineProps) {
  const { ai, ocr, tasks, monitor } = props
  const [tab, choose] = useState(props.findPlugin ? '未安装' : '已安装')
  const [state, update] = useState<Utilities>()
  const [busy, setBusy] = useState(false)
  const [problem, fail] = useState('')
  const [clear, setClear] = useState(false)
  useEffect(() => {
    if (showcase) return
    const ctl = new AbortController()
    fetch('/api/v1/utilities', { signal: ctl.signal })
      .then(async (r) => {
        if (r.status === 401) return ocr.lock()
        if (!r.ok) throw Error()
        const values = await r.json()
        if (!ctl.signal.aborted) update(values)
      })
      .catch(() => {
        if (!ctl.signal.aborted) fail('无法加载插件状态。')
      })
    return () => ctl.abort()
  }, [ocr.lock])
  async function togglePlugin(plugin: keyof Utilities) {
    if (showcase || busy || !state) return
    const removing = state[plugin]
    const discard = plugin === 'thumbnails' && removing && clear
    if (
      removing &&
      !window.confirm(
        plugin === 'trends'
          ? '卸载资源曲线？将停止采样并清除内存中的历史。'
          : '卸载缩略图？浏览时会直接读取原片。' +
              (discard ? '同时清空缩略图缓存，原件保留。' : '缓存保留，重新安装后可复用。'),
      )
    )
      return
    setBusy(true)
    fail('')
    const action = removing ? 'uninstall' : 'install'
    try {
      const r = await fetch('/api/v1/utilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, plugin, confirm: action, discard, confirmDiscard: discard }),
      })
      if (r.status === 401) return ocr.lock()
      if (!r.ok) throw Error()
      update(await r.json())
      setClear(false)
      if (plugin === 'thumbnails') ocr.refresh()
      if (plugin === 'thumbnails')
        window.dispatchEvent(new CustomEvent('preview-change', { detail: removing ? 'pause' : 'resume' }))
    } catch {
      fail('未能更新插件，请刷新重试。')
    } finally {
      setBusy(false)
    }
  }
  const installed = tab === '已安装'
  const ocrOn = !!ocr.status?.engine
  const visionOn = !!ai.status?.installed
  const videoOn = !!ai.clips.status?.installed
  const total = [state?.thumbnails, state?.trends, ocrOn, visionOn, videoOn].filter((v) => v !== undefined)
  const count = total.filter(Boolean).length
  function utility(key: keyof Utilities) {
    const thumb = key === 'thumbnails'
    const title = thumb ? '缩略图' : '资源曲线'
    const Icon = thumb ? Images : Activity
    return (
      <article className="panel offlinePlugin">
        <div className="row">
          <div className="offlineTitle">
            <div className={'symbol ' + (thumb ? 'blue' : 'green')}>
              <Icon size={22} />
            </div>
            <div>
              <h3>{title}</h3>
              <small>{thumb ? '照片小图与视频封面' : '最近 10 分钟 · 仅保存在内存'}</small>
            </div>
          </div>
          <button
            className={installed ? 'soft' : 'primary'}
            disabled={busy}
            onClick={() => void togglePlugin(key)}
          >
            {installed ? '卸载' : '安装'}
            {title}
          </button>
        </div>
        <p>
          {thumb
            ? '浏览时生成小图，默认最多缓存 256 MiB，可在资源监控中调整生成方式。卸载后直接读取原片，首次浏览可能变慢，HEIC 详情转换仍可使用。'
            : '每 5 秒采样一次，最多保留 120 个点，不写历史文件。关闭网页后仍采样，重启或卸载即清空。未安装时可以查看当前数值。'}
        </p>
        {installed && thumb && (
          <label className="batchAuto uninstallOption">
            <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
            卸载时清空小图缓存
          </label>
        )}
        {installed && (
          <button className="textBtn" onClick={monitor}>
            {thumb ? '查看预览缓存' : '查看资源曲线'}
          </button>
        )}
      </article>
    )
  }
  const planned = capabilities.filter((c) => !['ocr', 'vision'].includes(c.key))
  return (
    <section className="tool pluginPage">
      <div className="heading">
        <h1>插件中心</h1>
      </div>
      <div className="filters centerTabs" aria-label="插件分类">
        {['已安装', '未安装', '规划中'].map((name, i) => (
          <button
            key={name}
            className={tab === name ? 'active' : ''}
            aria-pressed={tab === name}
            onClick={() => {
              choose(name)
              setClear(false)
            }}
          >
            {name}
            <span>{[count, total.length - count, planned.length][i]}</span>
          </button>
        ))}
      </div>
      <p className="intro">
        {tab === '规划中'
          ? '以下能力还在规划，暂时无法安装。'
          : '插件由本地服务提供，安装状态对整座图库生效。'}
      </p>
      {problem && <p role="alert">{problem}</p>}
      {tab !== '规划中' ? (
        <>
          {state?.thumbnails === installed && (
            <>
              <h2>浏览</h2>
              {utility('thumbnails')}
            </>
          )}
          {(ocrOn === installed || visionOn === installed || videoOn === installed) && (
            <h2>画面与文字识别</h2>
          )}
          {ocrOn === installed && <TextPlugin {...props} />}
          {visionOn === installed && <VisionPlugin ai={ai} tasks={tasks} />}
          {videoOn === installed && <VisionPlugin ai={ai.clips} tasks={tasks} />}
          {state?.trends === installed && (
            <>
              <h2>监控</h2>
              {utility('trends')}
            </>
          )}
          {state && total.every((v) => v !== installed) && (
            <p className="pluginEmpty">
              {installed ? '尚未安装插件，可以切换到「未安装」选择需要的功能。' : '当前可用的插件都已安装。'}
            </p>
          )}
        </>
      ) : (
        <div className="panel plannedPlugins">
          {planned.map(({ title, icon: Icon, color, description }) => (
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
      )}
    </section>
  )
}

export function Plugins({
  findPlugin,
  monitor,
  ai,
  tasks,
  flags,
  items,
  toggle,
  ocr,
}: {
  ai: Inference
  tasks: () => void
  monitor: () => void
  findPlugin: boolean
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
    return (
      <OfflinePlugins
        findPlugin={findPlugin}
        monitor={monitor}
        ai={ai}
        ocr={ocr}
        show={flags.ocr}
        toggle={() => toggle('ocr')}
        tasks={tasks}
      />
    )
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
