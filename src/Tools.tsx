import { ScanText, Images, Sparkles, Film, Cpu, ShieldCheck, Plug } from 'lucide-react'
import { initialFeatures, showcase, type Feature, type Features } from './library'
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
function ProcessingPlugins({ ocr }: { ocr?: Ocr }) {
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
              <p>安装 FFmpeg 和 RapidOCR 后，设置 ONEPIC_OCR_PYTHON 并重启图库服务。</p>
            )}
          </details>
        )}
        <details>
          <summary>
            <span className="symbol blue">
              <Cpu size={21} />
            </span>
            <strong>GPU 加速</strong>
            <small>计划中</small>
          </summary>
          <p>将提供统一的加速插件接口，供照片和视频处理使用。可用设备上线后继续未完成的任务。</p>
          <p>计划在插件里设置连接地址、访问权限和可处理的内容。当前没有连接设备或传输媒体。</p>
        </details>
      </div>
    </>
  )
}

export function Plugins({
  flags,
  toggle,
  ocr,
}: {
  flags: Features
  toggle: (key: Feature) => void
  ocr?: Ocr
}) {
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
                ? '在视频详情或「处理任务」中启动识别。开关控制此浏览器的搜索和显示。正在进行的任务可单独暂停。'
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
      <ProcessingPlugins />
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
