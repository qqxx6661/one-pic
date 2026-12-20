import { Disclosure } from './Disclosure'
import type { TaskPanel } from './TaskCenter'
import { useEffect, useState } from 'react'
import { showcase, type Media } from './library'
import type { Ocr, Scope, Manage } from './Ocr'
import type { Pace } from './queueSummary'
import { Images, Film, Copy } from 'lucide-react'

type IndexStatus = {
  stepMs?: number
  pace?: Pace
  current?: { done: number; durationMs?: number }
  installed: boolean
  suspended: boolean
  waiting?: boolean
  counts: Partial<Record<'queued' | 'running' | 'complete' | 'failed' | 'paused', number>>
}
type State = IndexStatus & {
  configured: boolean
  online: boolean
  enhanced: boolean
  video: IndexStatus
  duplicates?: IndexStatus
}
type Action = 'install' | 'uninstall' | 'pause' | 'resume' | 'retry' | 'enhanced'

export function useInference(enabled: boolean, ocr: Ocr) {
  const [status, set] = useState<State>()
  const [pending, busy] = useState(false)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const lock = ocr.lock
  useEffect(() => {
    if (showcase || !enabled) {
      set(undefined)
      return
    }
    if (pending) return
    const controller = new AbortController()
    const signal = controller.signal
    let timer: number
    async function poll() {
      try {
        const r = await fetch('/api/v1/inference', { signal })
        if (r.status === 401) return lock()
        if (!r.ok) throw Error()
        const data: State = await r.json()
        if (signal.aborted) return
        set(data)
        if (data.configured || data.duplicates)
          timer = window.setTimeout(
            poll,
            data.counts.running ||
              data.counts.queued ||
              data.video?.counts.running ||
              data.video?.counts.queued ||
              data.duplicates?.counts.queued ||
              data.duplicates?.counts.running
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
    if (showcase) throw Error()
    const r = await fetch('/api/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (r.status === 401) lock()
    if (!r.ok) throw Error()
    return r.json()
  }
  function controls(video: boolean, duplicate = false) {
    const target = duplicate ? 'duplicates' : video ? 'video' : 'photo'
    const title = duplicate ? '重复与相似照片' : video ? '视频画面检索' : '照片画面检索'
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
        fail(duplicate ? '未能更新查重插件，请稍后重试。' : '未能更新插件，请检查本地推理服务。')
        return false
      } finally {
        busy(false)
      }
    }
    async function batch(
      data: { action: 'plan' | 'start'; scope: Scope; priority?: boolean } | (Manage & { scope: Scope }),
      signal?: AbortSignal,
    ) {
      const result = await post(duplicate ? 'duplicates/batch' : 'vision/batch', { ...data, target }, signal)
      if (data.action !== 'plan') {
        refresh((n) => n + 1)
        ocr.refresh()
      }
      return result
    }
    return {
      status: duplicate
        ? status?.duplicates && { ...status.duplicates, configured: true, online: true, enhanced: false }
        : video
          ? status?.video && {
              ...status.video,
              configured: status.configured,
              online: status.online,
              enhanced: status.enhanced,
            }
          : status,
      duplicate,
      video,
      title,
      pending,
      error,
      change,
      batch,
    }
  }
  return {
    ...controls(false),
    clips: controls(true),
    duplicates: controls(false, true),
    refresh: () => refresh((n) => n + 1),
  }
}
export type Inference = ReturnType<typeof useInference>

export type VisionControl = Inference['clips']
export function VisionPlugin({ ai, tasks }: { ai: VisionControl; tasks: (panel: TaskPanel) => void }) {
  const s = ai.status
  const [discard, setDiscard] = useState(false)
  const state = ai.duplicate
    ? s?.installed
      ? '已安装'
      : '可安装'
    : !s?.configured
      ? '需配置'
      : !s.online
        ? '服务离线'
        : s.installed
          ? '服务在线'
          : '可安装'
  return (
    <Disclosure
      icon={ai.duplicate ? Copy : ai.video ? Film : Images}
      title={ai.title}
      summary={
        ai.duplicate
          ? '按文件内容和画面比对 · 仅在本机处理'
          : ai.video
            ? '按描述查找视频片段 · 每 5 秒采样'
            : '用中英文描述搜索照片'
      }
      status={state}
      tone={s?.installed ? (s.online ? 'good' : 'warn') : 'quiet'}
    >
      <div className="offlinePlugin">
        <p>
          {ai.duplicate
            ? '在本机读取照片，计算文件指纹和画面特征。打开任务中心加入已有照片、查看分组和比较原片。不会自动删除或修改文件。'
            : ai.video
              ? '每 5 秒抽取一帧，可从搜索结果跳到最匹配的片段。可能漏掉短暂画面。与照片检索共用本地模型，单独排队，可断点续跑。'
              : '在任务中心为照片建立索引，然后到「智能搜索 → 画面」输入“海边的火车”或 “a dog”。'}
        </p>
        {s?.installed && s.configured && (
          <button
            className="textBtn"
            onClick={() => tasks(ai.duplicate ? 'duplicates' : ai.video ? 'video' : 'photo')}
          >
            {ai.duplicate ? '查看查重结果和任务' : '管理索引任务'}
          </button>
        )}
        {ai.duplicate ? (
          <p>无需推理容器。首次比对需要顺序读取原片，可按文件夹分批加入。</p>
        ) : !s ? (
          <p>正在检查本地推理服务…</p>
        ) : !s.configured ? (
          <p>
            需要部署本地推理容器。使用 <code>compose.ai.yaml</code>{' '}
            与原配置一起启动，已有图库和轻量识别仍可使用。
          </p>
        ) : !s.online ? (
          <p role="alert">推理容器未连接。连接恢复后自动续跑，手动暂停的任务保持暂停。</p>
        ) : (
          <p>推理服务在线 · 模型按需加载，空闲约 45 秒释放。</p>
        )}
        {s?.configured && (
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
              disabled={ai.pending || (!s.online && !s.installed)}
              onClick={() => {
                void ai.change(s.installed ? 'uninstall' : 'install', undefined, s.installed && discard)
                setDiscard(false)
              }}
            >
              {s.installed ? '卸载' : '安装'}
              {ai.title}
            </button>
          </div>
        )}
      </div>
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
          <p>内置 Tesseract。内存需求较低，适合清晰的印刷文字。小字、倾斜和中英混排更容易漏读。</p>
        </div>
        <div className={s?.enhanced ? 'current' : ''}>
          <strong>开启 · 增强模式</strong>
          <p>PP-OCRv4 更擅长中文、小字和复杂背景，会增加 CPU 和内存负载，英文空格仍可能丢失。</p>
        </div>
      </div>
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
        切换只影响新任务，旧照片可到任务中心重新识别。
      </p>
    </section>
  )
}

export function usePictureSearch(on: boolean, q: string, lock: () => void, broad: boolean, sources: string) {
  const [response, set] = useState<{ key: string; media: Media[]; error?: boolean }>()
  const query = on ? q.trim() : ''
  const key = query ? JSON.stringify([query, broad, sources]) : ''
  useEffect(() => {
    set(undefined)
    if (showcase || !key) return
    const controller = new AbortController()
    const signal = controller.signal
    const timer = window.setTimeout(async () => {
      try {
        const r = await fetch('/api/v1/search/vision', {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, broad }),
        })
        if (r.status === 401) return lock()
        if (!r.ok) throw Error()
        const result = await r.json()
        if (!signal.aborted) set({ key, media: result.media })
      } catch {
        if (!signal.aborted) set({ key, media: [], error: true })
      }
    }, 550)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, query, broad, lock])
  return key && response?.key === key
    ? { ...response, loading: false }
    : { media: [], error: false, loading: !!key }
}
