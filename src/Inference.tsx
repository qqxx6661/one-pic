import { desktop } from './library'
import { operation } from './operations'
import { Disclosure } from './Disclosure'
import { useEffect, useState } from 'react'
import { showcase, type Media } from './library'
import type { Ocr, Scope, Manage } from './Ocr'
import type { Pace } from './queueSummary'
import { Images, Film, Copy, Clapperboard, ScanFace } from 'lucide-react'

type IndexStatus = {
  stepMs?: number
  pace?: Pace
  current?: { done?: number; durationMs?: number; coveredMs?: number }
  installed: boolean
  suspended: boolean
  waiting?: boolean
  truncated?: number
  coverage?: {
    eligible: number
    complete: number
    queued: number
    running: number
    failed: number
    unindexed: number
  }
  counts: Partial<Record<'queued' | 'running' | 'complete' | 'failed' | 'paused', number>>
}
type State = IndexStatus & {
  desktopModels?: boolean
  download?: { phase: string; bytes: number }
  hardware?: { preferred: string; enabled: boolean; provider: string }
  configured: boolean
  online: boolean
  enhanced: boolean
  video: IndexStatus
  faces?: IndexStatus
  duplicates?: IndexStatus
  scenes?: IndexStatus
}
type Action = 'install' | 'uninstall' | 'pause' | 'resume' | 'retry' | 'enhanced'

export function useInference(enabled: boolean, ocr: Ocr) {
  const [status, set] = useState<State>()
  const [pending, busy] = useState(false)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const lock = ocr.lock
  useEffect(() => {
    if (!enabled) {
      set(undefined)
      return
    }
    if (pending) return
    const controller = new AbortController()
    const signal = controller.signal
    let timer: number
    async function poll() {
      try {
        const r = await operation('inference', { signal })
        if (r.status === 401) return lock()
        if (!r.ok) throw Error()
        const data: State = await r.json()
        if (signal.aborted) return
        set(data)
        if (data.configured || data.duplicates)
          timer = window.setTimeout(
            poll,
            data.download?.phase === 'loading' ||
              data.counts.running ||
              data.counts.queued ||
              data.video?.counts.running ||
              data.video?.counts.queued ||
              data.scenes?.counts.queued ||
              data.scenes?.counts.running ||
              data.duplicates?.counts.queued ||
              data.duplicates?.counts.running ||
              data.faces?.counts.queued ||
              data.faces?.counts.running
              ? 2500
              : 10000,
          )
      } catch {
        if (!signal.aborted) timer = window.setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [enabled, pending, revision, lock])
  async function post(path: string, body: object, signal?: AbortSignal) {
    const r = await operation(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (r.status === 401) lock()
    if (!r.ok) throw Error()
    return r.json()
  }
  function controls(target: 'scenes' | 'duplicates' | 'video' | 'photo' | 'faces') {
    const scene = target === 'scenes'
    const duplicate = target === 'duplicates'
    const face = target === 'faces'
    const video = scene || target === 'video'
    const title = scene
      ? '视频智能分段'
      : duplicate
        ? '重复与相似照片'
        : face
          ? '人脸识别'
          : video
            ? '视频画面检索'
            : '照片画面检索'
    async function installModels(download = false) {
      if (!desktop || pending) return
      busy(true)
      fail('')
      try {
        const r = await fetch('/api/v1/desktop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: download ? 'download' : 'models' }),
        })
        if (r.status === 401) {
          lock()
          return
        }
        if (!r.ok) throw Error()
        if (r.status !== 204) refresh((n) => n + 1)
      } catch {
        fail(
          download
            ? '未能开始下载，请稍后重试。'
            : '请先解压模型包，再选择包含三个模型文件的文件夹。文件不完整或版本不匹配时不会安装。',
        )
      } finally {
        busy(false)
      }
    }
    async function change(action: Action, value?: boolean, discard = false) {
      if (pending || !enabled) return
      if (
        action === 'uninstall' &&
        !window.confirm(
          discard
            ? '卸载' + title + '并清除该插件的全部索引及进度？无法撤销，原件保留。'
            : '停用' + title + '？保留索引和进度，重装后可继续。',
        )
      )
        return
      busy(true)
      fail('')
      try {
        set(
          await post('inference', {
            target,
            action,
            enabled: value,
            discard,
            confirm: discard ? 'discard' : undefined,
          }),
        )
        ocr.refresh()
        return true
      } catch {
        fail(
          scene
            ? '未能更新视频分段插件，请稍后重试。'
            : duplicate
              ? '未能更新查重插件，请稍后重试。'
              : '未能更新插件，请检查本地推理服务。',
        )
        return false
      } finally {
        busy(false)
      }
    }
    async function batch(
      data: { action: 'plan' | 'start'; scope: Scope; priority?: boolean } | (Manage & { scope: Scope }),
      signal?: AbortSignal,
    ) {
      const result = await post(
        scene ? 'scenes/batch' : duplicate ? 'duplicates/batch' : face ? 'faces/batch' : 'vision/batch',
        { ...data, target },
        signal,
      )
      if (data.action !== 'plan') {
        refresh((n) => n + 1)
        ocr.refresh()
      }
      return result
    }
    return {
      status:
        target === 'scenes' || target === 'duplicates'
          ? status?.[target] && {
              ...status[target],
              desktopModels: undefined,
              download: undefined,
              hardware: undefined,
              configured: true,
              online: true,
              enhanced: false,
            }
          : face
            ? status?.faces && {
                ...status.faces,
                desktopModels: undefined,
                download: undefined,
                hardware: undefined,
                configured: status.configured && !desktop,
                online: status.online,
                enhanced: false,
              }
            : video
            ? status?.video && {
                ...status.video,
                desktopModels: status.desktopModels,
                download: status.download,
                hardware: status.hardware,
                configured: status.configured,
                online: status.online,
                enhanced: status.enhanced,
              }
            : status,
      scene,
      duplicate,
      face,
      video,
      title,
      pending,
      error,
      change,
      installModels,
      batch,
    }
  }
  return {
    ...controls('photo'),
    clips: controls('video'),
    faces: controls('faces'),
    duplicates: controls('duplicates'),
    scenes: controls('scenes'),
    refresh: () => refresh((n) => n + 1),
  }
}
export type Inference = ReturnType<typeof useInference>

export type VisionControl = Inference['clips']
export function VisionPlugin({ ai, changed }: { ai: VisionControl; changed: (installed: boolean) => void }) {
  const s = ai.status
  const [discard, setDiscard] = useState(false)
  const gpu = s?.hardware
  const processor =
    ai.duplicate || ai.scene
      ? desktop
        ? '本机 · CPU'
        : '主容器 · CPU'
      : !desktop
        ? 'AI 容器 · CPU'
        : !gpu?.enabled
          ? '本机 · CPU'
          : gpu.provider === 'cpu'
            ? '本机 · CPU 回退'
            : '本机 · ' + gpu.preferred + (gpu.provider === 'idle' ? ' 优先' : ' + CPU')
  const needsModels = desktop && !ai.duplicate && !ai.scene && s?.desktopModels === false
  const state = needsModels
    ? '待下载'
    : ai.duplicate || ai.scene
      ? '可安装'
      : !s?.configured
        ? '待配置'
        : !s.online
          ? '未连接'
          : '可安装'
  const body = (
    <div className="offlinePlugin">
      <p>
        {ai.scene
          ? '用 CPU 检测镜头变化，在视频详情中按时间浏览和跳转。原视频保持不变。'
          : ai.duplicate
            ? '计算文件指纹和画面特征，不调用画面检索模型。展开插件即可加入已有照片、查看分组和比较原片。不会自动删除或修改文件。'
            : ai.face
              ? '在本地 AI 容器用纯 CPU（YuNet + SFace）检测照片人脸并保守聚类。你可以按人物浏览照片，自由命名、合并、拆分或隐藏路人。照片与特征均不外发。'
              : ai.video
                ? '每 5 秒抽取一帧，可从搜索结果跳到最匹配的片段。可能漏掉短暂画面。与照片检索共用本地模型，单独排队，可断点续跑。'
                : '为照片建立索引，然后到「超级搜索 → 画面」输入“海边的火车”或 “a dog”。'}
      </p>
      {ai.scene ? (
        <p>
          每秒检查两帧，优先识别明显切换，可能漏掉渐变和短镜头。只保存时间点，预览图按需读取。无需下载模型。
        </p>
      ) : ai.duplicate ? (
        <p>无需下载模型。首次比对需要顺序读取原片，可按文件夹分批加入。</p>
      ) : !s ? (
        <p>正在检查本地推理服务…</p>
      ) : needsModels ? (
        <>
          <p>
            照片和视频共用一个本机 SigLIP 模型包，约 365 MiB。点击下载会连接 Hugging
            Face，校验后安装至本机。也可离线选择解压目录。原片不会上传。
          </p>
          <button
            className="primary"
            disabled={ai.pending || s.download?.phase === 'loading'}
            onClick={() => void ai.installModels(true)}
          >
            {s.download?.phase === 'loading'
              ? '正在下载和校验 · ' + Math.floor(s.download.bytes / 1048576) + ' MiB'
              : '下载并安装模型'}
          </button>{' '}
          {s.download?.phase === 'failed' && (
            <p role="alert">下载或校验失败。请检查网络及可用空间，也可以选择本地目录。</p>
          )}
          <button
            className="soft"
            disabled={ai.pending || s.download?.phase === 'loading'}
            onClick={() => void ai.installModels()}
          >
            {ai.pending ? '正在校验…' : '选择模型文件夹'}
          </button>
        </>
      ) : !s.configured ? (
        <p>
          需要部署本地推理容器。使用 <code>compose.ai.yaml</code>{' '}
          与原配置一起启动，已有图库和轻量识别仍可使用。
        </p>
      ) : !s.online ? (
        <p role="alert">推理服务未连接。连接恢复后自动续跑，手动暂停的任务保持暂停。</p>
      ) : (
        <p>
          {!desktop &&
            (ai.face
              ? 'AI 容器用纯 CPU 执行人脸检测与特征提取，无需 GPU。'
              : ai.video
                ? '主容器抽帧，AI 容器负责画面编码。'
                : 'AI 容器负责照片和搜索文字编码。')}
          推理服务在线，模型空闲约 45 秒后释放。
        </p>
      )}
      {s?.configured && (!needsModels || s.installed) && (
        <div className="pluginActions">
          {s?.installed && (
            <label className="batchAuto uninstallOption">
              <input
                type="checkbox"
                checked={discard}
                onChange={(e) => setDiscard(e.target.checked)}
                disabled={ai.pending}
              />
              卸载时清除该插件的全部索引和进度
            </label>
          )}
          <button
            className={s.installed ? 'soft' : 'primary'}
            disabled={ai.pending || ((!s.online || needsModels) && !s.installed)}
            onClick={async () => {
              if (await ai.change(s.installed ? 'uninstall' : 'install', undefined, s.installed && discard))
                changed(!s.installed)
              setDiscard(false)
            }}
          >
            {s.installed ? '卸载' : '安装'}
            {ai.title}
          </button>
        </div>
      )}
    </div>
  )
  if (s?.installed)
    return (
      <details className="pluginSettings">
        <summary>
          插件设置<span>{processor}</span>
        </summary>
        {body}
      </details>
    )
  return (
    <Disclosure
      icon={ai.scene ? Clapperboard : ai.duplicate ? Copy : ai.face ? ScanFace : ai.video ? Film : Images}
      title={ai.title}
      summary={
        ai.scene
          ? '按镜头变化定位视频片段 · CPU'
          : ai.duplicate
            ? '按文件内容和画面比对 · 仅在本机处理'
            : ai.face
              ? '本地 CPU 识别照片人脸并自动分组 · 无需 GPU'
              : ai.video
                ? '按描述查找视频片段 · 每 5 秒采样'
                : '用中英文描述搜索照片'
      }
      status={state}
      tone="quiet"
    >
      {body}
    </Disclosure>
  )
}

export function EnhancedText({ ai }: { ai: Inference }) {
  const s = ai.status
  return (
    <section className="enhance">
      <div className="row">
        <h3>增强文字识别</h3>
        {s?.configured && (
          <button
            role="switch"
            aria-label="增强文字识别"
            className={'switch ' + (s.enhanced ? 'on' : '')}
            aria-checked={s.enhanced}
            disabled={ai.pending || (!s.online && !s.enhanced)}
            onClick={() => void ai.change('enhanced', !s.enhanced)}
          >
            <span />
          </button>
        )}
      </div>
      <div className="modeChoices">
        <div className={!s?.enhanced ? 'current' : ''}>
          <strong>关闭 · 轻量模式</strong>
          <p>
            {desktop
              ? '使用 系统文字识别引擎离线识别，长边最多 1120 像素。适合清晰文字，资源占用较低。'
              : '内置 Tesseract。内存需求较低，适合清晰的印刷文字。小字、倾斜和中英混排更容易漏读。'}
          </p>
        </div>
        <div className={s?.enhanced ? 'current' : ''}>
          <strong>开启 · 增强模式</strong>
          <p>
            {desktop
              ? '长边提高至 2240 像素，在 Mac 上同时启用语言纠错。有助于识别小字，速度较慢，也可能误改专有名词。'
              : 'PP-OCRv4 更擅长中文、小字和复杂背景，会增加 CPU 和内存负载，英文空格仍可能丢失。'}
          </p>
        </div>
      </div>
      {desktop ? (
        <p>
          两种模式都使用系统自带的文字识别，Windows 需安装对应语言的 OCR
          包，无需安装画面检索模型。切换影响新任务，也可重新识别已有照片。
        </p>
      ) : (
        <>
          <p>
            增强模式和画面检索共用一个推理镜像，首次拉取约 438
            MiB，解压后占用更多磁盘。已部署时切换无需再下载，关闭也不会删除镜像。两种模式都会保存识别结果和命中小图。
          </p>
          <p>
            {!s?.configured
              ? '需要先部署 compose.ai.yaml 中的本地推理容器。'
              : !s.online
                ? '推理容器未连接。'
                : '默认推理上限为 1 核、896 MiB，空闲约 45 秒释放模型。'}
            切换只影响新任务，可在下方选择旧照片重新识别。
          </p>
        </>
      )}
    </section>
  )
}

export function usePictureSearch(
  on: boolean,
  q: string,
  lock: () => void,
  broad: boolean,
  sources: string,
  composing = false,
) {
  const [response, set] = useState<{ key: string; media: Media[]; error?: string }>()
  const query = on && !composing ? q.trim() : ''
  const key = query ? JSON.stringify([query, broad, sources]) : ''
  useEffect(() => {
    set(undefined)
    if (showcase || !key) return
    const controller = new AbortController()
    const signal = controller.signal
    const run = async (attempt: number) => {
      try {
        const r = await fetch('/api/v1/search/vision', {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, broad }),
        })
        if (r.status === 401) return lock()
        if (r.status === 409 && attempt === 0) {
          await new Promise((res) => window.setTimeout(res, 650))
          if (!signal.aborted) return run(1)
          return
        }
        if (!r.ok) {
          let msg = '画面检索暂不可用，请检查本地推理服务后重试。'
          try {
            const payload = await r.json()
            if (payload?.error) msg = payload.error
          } catch {}
          if (!signal.aborted) set({ key, media: [], error: msg })
          return
        }
        const result = await r.json()
        if (!signal.aborted) set({ key, media: result.media })
      } catch {
        if (!signal.aborted)
          set({ key, media: [], error: '画面检索请求中断或网络异常，请稍后重试。' })
      }
    }
    const timer = window.setTimeout(() => void run(0), 550)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, query, broad, lock])
  return key && response?.key === key
    ? { ...response, loading: false }
    : { media: [], error: undefined as string | undefined, loading: !!key }
}
