import { useEffect, useState } from 'react'
import { showcase, type Media } from './library'
import type { Ocr, Scope, Manage } from './Ocr'
import { Images } from 'lucide-react'

type State = {
  configured: boolean
  online: boolean
  installed: boolean
  suspended: boolean
  waiting?: boolean
  automatic?: { scope: Scope } | null
  enhanced: boolean
  counts: Partial<Record<'queued' | 'running' | 'complete' | 'failed' | 'paused', number>>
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
        if (data.configured)
          timer = window.setTimeout(poll, data.counts.running || data.counts.queued ? 2500 : 10000)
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
  async function change(action: Action, value?: boolean, discard = false) {
    if (pending || !enabled) return
    if (
      action === 'uninstall' &&
      !window.confirm(
        discard
          ? '卸载画面检索并清除全库画面索引及进度？无法撤销，原件保留。'
          : '停用整座图库的画面检索？保留索引和进度，重装后可继续。',
      )
    )
      return
    busy(true)
    fail('')
    try {
      set(
        await post('inference', {
          action,
          enabled: value,
          discard,
          confirm: discard ? 'discard' : undefined,
        }),
      )
      ocr.refresh()
    } catch {
      fail('未能更新插件，请检查本地推理服务。')
    } finally {
      busy(false)
    }
  }
  async function batch(
    data:
      | { action: 'plan' | 'start' | 'disableAuto'; scope: Scope; auto?: boolean }
      | (Manage & { scope: Scope }),
    signal?: AbortSignal,
  ) {
    const result = await post('vision/batch', data, signal)
    if (data.action !== 'plan') refresh((n) => n + 1)
    return result
  }
  return { status, pending, error, change, batch }
}
export type Inference = ReturnType<typeof useInference>

export function LocalPlugins({ ai, ocr, tasks }: { ai: Inference; ocr: Ocr; tasks: () => void }) {
  const s = ai.status
  const [discard, setDiscard] = useState(false)
  return (
    <>
      <h2>本地 AI</h2>
      <article className="panel offlinePlugin">
        <div className="row">
          <div className="offlineTitle">
            <div className="symbol blue">
              <Images size={22} />
            </div>
            <div>
              <h3>画面检索</h3>
              <small>中英文描述 · 照片</small>
            </div>
          </div>
          {s?.configured && (
            <button
              className={s.installed ? 'soft' : 'primary'}
              disabled={ai.pending || (!s.online && !s.installed)}
              onClick={() => {
                void ai.change(s.installed ? 'uninstall' : 'install', undefined, s.installed && discard)
                setDiscard(false)
              }}
            >
              {s.installed ? '卸载画面检索' : '安装画面检索'}
            </button>
          )}
        </div>
        <p>在任务中心为照片建立索引，然后到「智能搜索 → 画面」输入“海边的火车”或 “a dog”。</p>
        {s?.installed && s.configured && (
          <button className="textBtn" onClick={tasks}>
            管理照片索引 · 已完成 {s.counts.complete ?? 0} 张
          </button>
        )}
        {s?.installed && (
          <label className="batchAuto uninstallOption">
            <input
              type="checkbox"
              checked={discard}
              onChange={(e) => setDiscard(e.target.checked)}
              disabled={ai.pending}
            />
            卸载时同时清除全库画面索引和进度
          </label>
        )}
        <div className="lineRow">
          <div>
            <h3>增强文字识别</h3>
            <p>使用 PP-OCRv4 识别照片与视频。新任务按当前选择处理。已完成的照片可在任务中心重新识别。</p>
          </div>
          {s?.configured && ocr.status?.engine && (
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
        {!s ? (
          <p>正在检查本地推理服务…</p>
        ) : !s.configured ? (
          <p>
            这两项功能需要在 NAS 部署可选的推理容器。使用 <code>compose.ai.yaml</code>{' '}
            与原配置一起启动，已有图库和轻量识别仍可使用。
          </p>
        ) : !s.online ? (
          <p role="alert">推理容器未连接。连接恢复后自动续跑，手动暂停的任务保持暂停。</p>
        ) : (
          <p>
            推理服务在线 · 模型按需加载，空闲约 45 秒释放。
            {!ocr.status?.engine ? '请先安装「画面文字」开启增强识别。' : ''}
          </p>
        )}
        {ai.error && <p role="alert">{ai.error}</p>}
      </article>
    </>
  )
}

export function usePictureSearch(on: boolean, q: string, lock: () => void, broad: boolean) {
  const [response, set] = useState<{ key: string; media: Media[]; error?: boolean }>()
  const query = on ? q.trim() : ''
  const key = query ? JSON.stringify([query, broad]) : ''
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
