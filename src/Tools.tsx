import { desktop } from './library'
import { operation } from './operations'
import { Disclosure } from './Disclosure'
import { PreviewSettings } from './Previews'
import { TaskCenter, type QueueOptions, type TaskPanel } from './TaskCenter'
import { useState, useEffect, type ReactNode } from 'react'
import { EnhancedText, VisionPlugin, type Inference } from './Inference'
import { ScanFace, ScanText, Images, Sparkles, Film, ShieldCheck, Plug } from 'lucide-react'
import { initialFeatures, showcase, type Feature, type Features, type Media } from './library'
import { Colab } from './Colab'
import type { Ocr } from './Ocr'

const capabilities = [
  {
    key: 'scenes',
    title: '视频分段',
    icon: Film,
    description: '按镜头变化提取代表画面，支持按时间跳转。',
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
    description: '计划用关键帧和识别文字生成全片概述与章节。优先支持自有 GPU 加速，具体配置待实测。',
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
function TextPlugin({
  ai,
  ocr,
  show,
  toggle,
  changed,
}: {
  ai: Inference
  ocr: Ocr
  show: boolean
  toggle: () => void
  changed: (installed: boolean) => void
}) {
  const active = !!ocr.status?.engine
  const bundled = !!ocr.status?.bundled
  const [discard, setDiscard] = useState(false)
  const processor = desktop ? '本机 · 系统识别' : ai.status?.enhanced ? 'AI 容器 · CPU' : '主容器 · CPU'
  const mode = !bundled ? 'RapidOCR' : ai.status?.enhanced ? '增强模式' : '轻量模式'
  const body = (
    <div className="offlinePlugin">
      {!bundled ? (
        <p>
          {active
            ? '使用本地 CPU 每 2 秒抽取一帧。'
            : '请在服务器配置 RapidOCR 或使用内置文字识别的 NAS 镜像。'}
        </p>
      ) : (
        <details>
          <summary>识别方式与资源占用</summary>
          <p>
            {desktop
              ? '使用本机系统文字识别引擎，离线识别中英文。'
              : ai.status?.enhanced
                ? '增强模式使用 PP-OCRv4，长边最多 2240 像素。'
                : '轻量模式使用 Tesseract，长边最多 1120 像素。'}
            与媒体预览共享资源。可在「资源监控」调节处理速度。照片识别一次，实况只读静态照片，视频每 2
            秒识别一帧。短暂、小字或复杂背景可能漏识或误识。卸载时默认保留进度和索引，重新安装会继续之前的任务。
          </p>
        </details>
      )}
      {active && (
        <>
          {bundled && <EnhancedText ai={ai} />}
          <div className="lineRow">
            <div>
              <h3>显示识别结果</h3>
              <p>仅影响本机的文字搜索和详情展示，后台任务照常运行。</p>
            </div>
            <Switch label="显示识别结果" on={show} set={toggle} />
          </div>
        </>
      )}
      {bundled && (
        <div className="pluginActions">
          {active && (
            <label className="batchAuto uninstallOption">
              <input
                type="checkbox"
                disabled={ocr.configuring}
                checked={discard}
                onChange={(e) => setDiscard(e.target.checked)}
              />
              卸载时同时清除全库文字索引、命中小图和进度
            </label>
          )}
          <button
            className={active ? 'soft' : 'primary'}
            disabled={ocr.configuring}
            onClick={async () => {
              if (await ocr.configure(active ? 'uninstall' : 'install', active && discard)) changed(!active)
              setDiscard(false)
            }}
          >
            {ocr.configuring ? '处理中…' : active ? '卸载' : '安装插件'}
          </button>
        </div>
      )}
    </div>
  )
  if (active)
    return (
      <details className="pluginSettings">
        <summary>
          插件设置<span>{processor + (desktop ? '' : ' · ' + mode) + (show ? '' : ' · 本机已隐藏')}</span>
        </summary>
        {body}
      </details>
    )
  return (
    <Disclosure
      title="画面文字"
      icon={ScanText}
      color="green"
      summary={bundled ? '识别照片和视频中的中英文' : '识别视频中的中英文'}
      status={bundled ? '可安装' : '未配置'}
      tone="quiet"
    >
      {body}
    </Disclosure>
  )
}

type Utilities = { thumbnails?: boolean }
export type PluginTab = '已安装' | '未安装' | '规划中'
type PluginProps = {
  tab: PluginTab
  choose: (tab: PluginTab, panel?: TaskPanel) => void
  ai: Inference
  children: ReactNode
}
type OfflineProps = PluginProps & {
  queues: QueueOptions
  show: boolean
  toggle: () => void
}
function OfflinePlugins({ ai, queues, tab, choose, show, toggle, children }: OfflineProps) {
  const { ocr } = queues
  function changed(panel: TaskPanel) {
    return (installed: boolean) => choose('已安装', installed ? panel : undefined)
  }
  function textPlugin() {
    return <TextPlugin ai={ai} ocr={ocr} show={show} toggle={toggle} changed={changed('text')} />
  }
  const [state, update] = useState<Utilities>()
  const [busy, setBusy] = useState(false)
  const [problem, fail] = useState('')
  const [clear, setClear] = useState(false)
  useEffect(() => {
    const ctl = new AbortController()
    operation('utilities', { signal: ctl.signal })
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
  async function toggleThumbnails() {
    if (busy || !state) return
    const plugin = 'thumbnails'
    const removing = state.thumbnails
    const discard = !!removing && clear
    if (
      removing &&
      !window.confirm(
        '卸载缩略图？浏览时会直接读取原片。' +
          (discard ? '同时清空缩略图缓存，原件保留。' : '缓存保留，重新安装后可复用。'),
      )
    )
      return
    setBusy(true)
    fail('')
    const action = removing ? 'uninstall' : 'install'
    try {
      const r = await operation('utilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, plugin, confirm: action, discard, confirmDiscard: discard }),
      })
      if (r.status === 401) return ocr.lock()
      if (!r.ok) throw Error()
      update(await r.json())
      setClear(false)
      ocr.refresh()
      window.dispatchEvent(new CustomEvent('preview-change', { detail: removing ? 'pause' : 'resume' }))
    } catch {
      fail('未能更新插件，请刷新重试。')
    } finally {
      setBusy(false)
    }
  }
  const installed = tab === '已安装'
  const ocrOn = !!ocr.status?.engine
  const visionOn = ai.status?.installed
  const videoOn = ai.clips.status?.installed
  const sceneOn = ai.scenes.status?.installed
  const duplicateOn = ai.duplicates.status?.installed
  const gpu = ai.status?.hardware
  const total = [gpu?.enabled, state?.thumbnails, ocrOn, visionOn, videoOn, sceneOn, duplicateOn].filter(
    (v) => v !== undefined,
  )
  const count = total.filter(Boolean).length
  function thumbnails() {
    const mode = ocr.status?.sync?.previews
    const status = !installed ? '可安装' : mode === 'paused' ? '已暂停' : '已启用'
    const method = mode === 'idle' ? ' · 空闲时生成' : mode === 'demand' ? ' · 按需生成' : ''
    return (
      <Disclosure
        title="缩略图"
        icon={Images}
        color="blue"
        summary={'照片小图与视频封面' + (installed ? method : '')}
        status={status}
        tone={!installed ? 'quiet' : mode === 'paused' ? 'warn' : 'good'}
      >
        <div className="offlinePlugin">
          <p>
            {desktop ? '本机' : '主容器'}使用 CPU
            生成预览。缓存独立保存在应用数据目录，不写入原片文件夹。卸载后直接读取原片，首次浏览可能变慢，HEIC
            详情转换仍可使用。
          </p>
          {installed && <PreviewSettings refresh={ocr.refresh} />}
          <div className="pluginActions">
            {installed && (
              <label className="batchAuto uninstallOption">
                <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
                卸载时清空小图缓存
              </label>
            )}
            <button
              className={installed ? 'soft' : 'primary'}
              disabled={busy}
              onClick={() => void toggleThumbnails()}
            >
              {installed ? '卸载缩略图' : '安装缩略图'}
            </button>
          </div>
        </div>
      </Disclosure>
    )
  }
  const planned = [
    ...capabilities.filter((c) => c.key === 'summary'),
    {
      key: 'faces',
      title: '人物分组',
      icon: ScanFace,
      color: 'green',
      description: '在本地识别相似人脸，建议分组，由你确认和命名。照片和人脸特征均不外发。',
    },
  ]
  return (
    <section className="tool pluginPage">
      <div className="heading">
        <h1>插件中心</h1>
      </div>
      <div className="filters centerTabs" aria-label="插件分类">
        {(['已安装', '未安装', '规划中'] as const).map((name, i) => (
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
          : showcase
            ? '插件操作与任务进度为模拟，刷新后重置。'
            : desktop
              ? '插件在本机运行，安装状态对整座图库生效。'
              : ai.status?.configured
                ? '主容器和 AI 容器共用宿主机的 CPU。展开插件可查看运行位置。'
                : '插件在主容器内运行。画面检索和增强文字识别需要单独的 AI 容器。'}
      </p>
      {problem && <p role="alert">{problem}</p>}
      {ai.error && <p role="alert">{ai.error}</p>}
      {ocr.problem && <p role="alert">{ocr.problem}</p>}
      {tab !== '规划中' ? (
        <>
          {desktop && gpu && gpu.enabled === installed && (
            <Disclosure
              title="硬件加速"
              icon={Plug}
              color="blue"
              summary={'画面检索 · ' + gpu.preferred}
              status={installed ? '已启用' : '可安装'}
            >
              <div className="offlinePlugin">
                <p>
                  照片与视频的画面检索优先使用 {gpu.preferred}。系统决定哪些算子交给硬件，无法使用时回退
                  CPU。可能占用更多显存，首次加载可能较慢。无需重建索引。
                </p>
                {installed && (
                  <p>
                    最近使用的推理后端 ·{' '}
                    {gpu.provider === 'idle'
                      ? '等待首次推理'
                      : gpu.provider === 'cpu'
                        ? 'CPU 回退'
                        : gpu.preferred + ' + CPU'}
                  </p>
                )}
                <button
                  className="soft"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    fail('')
                    try {
                      const res = await operation('desktop', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'hardware', enabled: !installed }),
                      })
                      if (!res.ok) throw Error()
                      ai.refresh()
                      choose(installed ? '未安装' : '已安装')
                    } catch {
                      fail('未能切换硬件加速。')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  {installed ? '停用并卸载' : '安装并启用'}
                </button>
              </div>
            </Disclosure>
          )}
          {installed ? (
            <TaskCenter
              {...queues}
              ai={ai}
              settings={({ index, key }) =>
                index ? <VisionPlugin ai={index} changed={changed(key)} /> : textPlugin()
              }
            >
              {children}
            </TaskCenter>
          ) : (
            <>
              {(!ocrOn || visionOn === false || videoOn === false) && <h2>画面与文字识别</h2>}
              {!ocrOn && textPlugin()}
              {visionOn === false && <VisionPlugin ai={ai} changed={changed('photo')} />}
              {videoOn === false && <VisionPlugin ai={ai.clips} changed={changed('video')} />}
              {sceneOn === false && (
                <>
                  <h2>视频</h2>
                  <VisionPlugin ai={ai.scenes} changed={changed('scenes')} />
                </>
              )}
              {duplicateOn === false && (
                <>
                  <h2>照片整理</h2>
                  <VisionPlugin ai={ai.duplicates} changed={changed('duplicates')} />
                </>
              )}
            </>
          )}
          {state?.thumbnails === installed && (
            <>
              <h2>图库浏览</h2>
              {thumbnails()}
            </>
          )}
          {!ai.status && <p className="intro">正在检查本地推理服务…</p>}
          {state && ai.status && total.every((v) => v !== installed) && (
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
  queues,
  flags,
  items,
  toggle,
  ...props
}: PluginProps & {
  queues?: QueueOptions
  flags: Features
  items: Media[]
  toggle: (key: Feature) => void
}) {
  const ocr = queues?.ocr
  if (ocr && !ocr.status)
    return (
      <section className="tool">
        <h1>插件中心</h1>
        <p>{ocr.problem || '正在读取插件…'}</p>
      </section>
    )
  if (queues)
    return <OfflinePlugins {...props} queues={queues} show={flags.ocr} toggle={() => toggle('ocr')} />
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
      {props.children}
      {import.meta.env.MODE !== 'nas' && (
        <>
          <h2>处理服务</h2>
          <div className="panel providers">
            <Colab items={items} />
          </div>
        </>
      )}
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

export function StorageNote() {
  return (
    <div className="note">
      <ShieldCheck size={19} />
      <span>导入的媒体保存在此浏览器，不会上传。清除网站数据会移除这些副本，请保留原件。</span>
    </div>
  )
}
