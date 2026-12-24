import { operation } from './operations'
import type { QueuePolicy, Pace } from './queueSummary'
import type { PriorityBatch, SyncInfo } from './Queue'
import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { showcase, type Media } from './library'

const states = {
  queued: '排队中',
  running: '识别中',
  paused: '已暂停',
  failed: '识别失败',
  complete: '已完成',
}
type Job = { id: string; state: keyof typeof states; done: number; durationMs: number | null }
export type Scope = 'all' | { mount: string; relative: string; token: string }
export type Rule = { scope: Scope; kind: 'all' | 'photo' | 'video' }
export type Manage = {
  action: 'clear' | 'rebuild'
  confirm: 'clear' | 'rebuild'
  stored: number
  total: number
}
type Status = {
  reader?: boolean
  sync?: SyncInfo
  hold?: 'memory' | 'disk' | null
  priority?: PriorityBatch[]
  backgroundRevision?: number
  waiting?: boolean
  counts?: Partial<Record<keyof typeof states, number>>
  current?: { id: string; done: number }
  slots?: number
  policy?: QueuePolicy
  pace?: Pace
  enhanced?: boolean
  bundled?: string
  photos?: boolean
  suspended?: boolean
  engine: string | null
  stepMs?: number
  jobs: Job[]
}
type Match = {
  item?: Media
  mediaId: string
  atMs: number
  lastMs: number
  text: string
  confidence: number
  preview: string
}
type Page = { hits: Match[]; nextOffset: number | null }
const empty: Page = { hits: [], nextOffset: null }
const base = '/api/v1/'
const active = (job: Job) => job.state === 'queued' || job.state === 'running'

export function useOcr(enabled: boolean, lock: () => void) {
  const [status, setStatus] = useState<Status>()
  const [problem, setProblem] = useState('')
  const [configuring, busy] = useState(false)
  const [ids, watch] = useState<string[]>([])
  const request = JSON.stringify({ ids })
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!enabled) {
      setStatus(undefined)
      return
    }
    const abort = new AbortController()
    let timer: number
    async function update() {
      try {
        const res = await operation('ocr/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request,
          signal: abort.signal,
        })
        if (res.status === 401) return lock()
        if (!res.ok) throw Error()
        const next: Status = await res.json()
        if (abort.signal.aborted) return
        setStatus(next)
        setProblem('')
        timer = window.setTimeout(
          update,
          !next.suspended && (next.counts?.queued || next.counts?.running)
            ? 1000
            : next.priority?.length || next.sync?.scanning
              ? 2500
              : 10000,
        )
      } catch {
        if (!abort.signal.aborted) {
          setProblem('无法读取识别进度，正在重试')
          timer = window.setTimeout(update, 5000)
        }
      }
    }
    void update()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [enabled, revision, lock, request])

  async function change(id: string, action: 'start' | 'pause' | 'delete') {
    if (!enabled || !status?.engine) return
    if (action === 'delete' && !window.confirm('清除此项的识别文字、识别缩略图和任务进度？原件将保留。'))
      return
    return updateTask(
      'ocr/' + id + (action === 'pause' ? '/pause' : ''),
      action === 'delete' ? 'DELETE' : 'POST',
    )
  }
  async function updateTask(path: string, method: string, body?: object) {
    if (!enabled || !status?.engine) return
    try {
      const res = await operation(path, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: { 'Content-Type': 'application/json', 'X-OnePic-Compact': '1' },
      })
      if (res.status === 401) return lock()
      if (!res.ok) throw Error()
      const data: Status = await res.json()
      setStatus((prev) => ({
        ...data,
        slots: prev?.slots,
        policy: prev?.policy,
        sync: prev?.sync,
        priority: prev?.priority,
      }))
      refresh((n) => n + 1)
      return true
    } catch {
      setProblem('操作失败，请重新扫描图库后重试')
      return false
    }
  }
  function suspend(suspended: boolean) {
    return updateTask('plugins/ocr', 'POST', { suspended })
  }
  async function configure(action: 'install' | 'uninstall', discard = false) {
    if (!enabled || !status?.bundled || configuring) return
    if (
      action === 'uninstall' &&
      !window.confirm(
        discard
          ? '卸载画面文字并清除全库识别文字、命中小图和进度？无法撤销，原件保留。'
          : '从这座图库卸载文字识别？保留结果和进度，重装后继续。',
      )
    )
      return
    busy(true)
    try {
      const res = await operation('plugins/ocr/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OnePic-Compact': '1' },
        body: JSON.stringify({ action, confirm: action, discard, confirmDiscard: discard }),
      })
      if (res.status === 401) return lock()
      if (!res.ok) throw Error()
      const data: Status = await res.json()
      setStatus((prev) => ({
        ...data,
        slots: prev?.slots,
        policy: prev?.policy,
        sync: prev?.sync,
        priority: prev?.priority,
      }))
      setProblem('')
      refresh((n) => n + 1)
      return true
    } catch {
      setProblem('未能更改插件，请检查图库和已有识别服务。')
    } finally {
      busy(false)
    }
  }
  async function batch(
    data: ({ action: 'plan' | 'start'; upgrade?: boolean; priority?: boolean } & Rule) | (Manage & Rule),
    signal?: AbortSignal,
  ) {
    if (!enabled || !status?.engine) throw Error()
    const res = await operation('ocr/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal,
    })
    if (res.status === 401) lock()
    if (!res.ok) throw Error()
    const result = await res.json()
    if (data.action !== 'plan') refresh((n) => n + 1)
    return result
  }
  return {
    status,
    problem,
    change,
    lock,
    watch,
    batch,
    suspend,
    configure,
    configuring,
    refresh: () => refresh((n) => n + 1),
  }
}
export type Ocr = ReturnType<typeof useOcr>

// The search string stays out of URLs. Drop superseded requests as the user types.
export function useTextHits(ocr: Ocr | undefined, query: string, mediaId?: string) {
  const [result, setResult] = useState<Page & { key: string }>()
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const jobs = ocr?.status?.jobs.filter((j) => j.id === mediaId)
  const key =
    ocr?.status?.engine && (query.trim() || mediaId)
      ? JSON.stringify([query, mediaId, jobs?.map((j) => j.id)])
      : ''
  // Keep the current results visible during indexing. Avoid resetting paged searches on each frame.
  const progress =
    offset === 0
      ? mediaId
        ? jobs?.map((j) => j.done).join(',')
        : JSON.stringify([ocr?.status?.counts?.complete, ocr?.status?.current])
      : ''
  const lock = ocr?.lock
  useEffect(() => {
    setOffset(0)
  }, [key])
  useEffect(() => {
    setError(false)
    if (showcase || !key) {
      setLoading(false)
      setResult(undefined)
      return
    }
    setLoading(true)
    const controller = new AbortController()
    const signal = controller.signal
    const timer = window.setTimeout(
      async () => {
        try {
          const res = await fetch(base + 'search/ocr', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({ query, mediaId, offset, includeMedia: !mediaId }),
          })
          if (res.status === 401) return lock?.()
          if (!res.ok) throw Error()
          const data: Page & { media?: Media[] } = await res.json()
          if (data.media) {
            const items = new Map(data.media.map((m) => [m.id, m]))
            for (const hit of data.hits) hit.item = items.get(hit.mediaId)
          }
          if (!signal.aborted)
            setResult((prev) => ({
              key,
              nextOffset: data.nextOffset,
              hits: offset && prev?.key === key ? [...prev.hits, ...data.hits] : data.hits,
            }))
        } catch {
          if (!signal.aborted) setError(true)
        } finally {
          if (!signal.aborted) setLoading(false)
        }
      },
      mediaId ? 0 : 180,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, lock, offset, query, mediaId, progress])
  const page = result?.key === key ? result : empty
  return {
    hits: page.hits,
    error,
    loading,
    more: page.nextOffset !== null && (
      <button className="soft moreHits" disabled={loading} onClick={() => setOffset(page.nextOffset!)}>
        加载更多
      </button>
    ),
  }
}

type ActionProps = { ocr: Ocr; item: Media; job?: Job; enabled: boolean }
export function OcrActions({ ocr, item, job, enabled }: ActionProps) {
  const { status, change } = ocr
  const total = job?.durationMs && status?.stepMs ? Math.ceil(job.durationMs / status.stepMs) : 0
  const running = job && active(job)
  return (
    <div className="ocrControls">
      <div>
        <small>
          {job ? (status?.suspended && job.state === 'queued' ? '等待恢复' : states[job.state]) : '未识别'}
          {job && total && ['running', 'paused'].includes(job.state)
            ? ' · ' + Math.floor((job.done / total) * 100) + '%'
            : ''}
        </small>
        {job?.state === 'failed' && <p>请重试，或在插件中心检查设置。</p>}
      </div>
      {running ? (
        <button className="soft" onClick={() => change(item.id, 'pause')}>
          暂停
        </button>
      ) : (
        enabled &&
        job?.state !== 'complete' && (
          <button className="soft" onClick={() => change(item.id, 'start')}>
            {status?.suspended
              ? '加入队列'
              : job?.state === 'failed'
                ? '重试'
                : job
                  ? '继续识别'
                  : '识别文字'}
          </button>
        )
      )}
      {job && (
        <button className="icon" title="清除识别结果" onClick={() => change(item.id, 'delete')}>
          <Trash2 size={17} />
        </button>
      )}
    </div>
  )
}
