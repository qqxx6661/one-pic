import { operation, simulation } from './operations'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpToLine, ChevronDown, CircleAlert, CircleCheck, ListOrdered, RefreshCw } from 'lucide-react'
import { queueRows, type Plugin } from './queueSummary'
import type { Ocr, Rule } from './Ocr'
import type { Inference } from './Inference'
import type { useFolders } from './Folders'

export type SyncInfo = {
  previews?: 'off' | 'paused' | 'idle' | 'demand'
  at: number | null
  serverTime: number
  minutes: number
  next: number | null
  retryAt: number
  failed: boolean
  scanning: boolean
  stats?: { added: number; updated: number; removed: number; unavailable?: number }
}
const stamp = (value: number) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
export function SyncStatus({
  state,
  busy,
  photos,
  videos,
  scan,
  folders,
  discoveries,
  ocr,
  ai,
}: {
  ocr: Ocr
  ai: Inference
  state?: SyncInfo
  busy: boolean
  photos: number
  videos: number
  scan: () => void
  folders: () => void
  discoveries?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, toggle] = useState(false)
  const [remaining, setRemaining] = useState(0)
  useEffect(() => {
    const delay = state ? state.retryAt - state.serverTime : 0
    if (delay <= 0) {
      setRemaining(0)
      return
    }
    const until = Date.now() + delay
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      setRemaining(left)
      if (!left) clearInterval(timer)
    }
    const timer = window.setInterval(tick, 1000)
    tick()
    return () => clearInterval(timer)
  }, [state])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        toggle(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const scanning = busy || state?.scanning
  const failed = !scanning && state?.failed
  const label = scanning ? '扫描中' : failed ? '同步异常' : state?.at ? '已同步' : '待同步'
  const totals = photos.toLocaleString() + ' 张照片 · ' + videos.toLocaleString() + ' 个视频'
  const notices = open ? (simulation?.notices().length ?? discoveries ?? 0) : 0
  const rows = open ? queueRows(ocr, ai, photos, videos) : []
  const Icon = scanning || (!state?.at && !failed) ? RefreshCw : failed ? CircleAlert : CircleCheck
  return (
    <div ref={root} className="syncStatus">
      <button
        className="syncTrigger"
        ref={trigger}
        aria-expanded={open}
        onClick={() => toggle(!open)}
        title="查看图库同步详情"
      >
        <Icon size={17} color={failed ? 'var(--warn)' : scanning ? 'var(--accent)' : 'var(--positive)'} />
        <span>
          <span>{label}</span>
          <small>{totals}</small>
        </span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="syncDetails">
          <strong className="syncTotals">{totals}</strong>
          <p>{state?.at ? '上次同步 ' + stamp(state.at) : '尚未完成同步'}</p>
          {failed ? (
            <p role="alert">请检查图库文件夹及读取权限。</p>
          ) : (
            state?.stats && (
              <p>
                新增 {state.stats.added} · 更新 {state.stats.updated} · 移出索引 {state.stats.removed}
              </p>
            )
          )}
          <p>{state?.next ? '下次检查 ' + stamp(state.next) : '未安排下次检查'}</p>
          {notices > 0 && (
            <button
              className="textBtn"
              onClick={() => {
                toggle(false)
                folders()
              }}
            >
              查看新发现的文件夹 · {notices}
            </button>
          )}
          {rows.length > 0 && (
            <div className="syncQueues">
              {rows.map(({ title, plugin, total, complete, pending, failed }) => (
                <div key={plugin}>
                  <div>
                    <strong>{title}</strong>
                    <span>
                      {complete.toLocaleString()} / {total.toLocaleString()}
                    </span>
                  </div>
                  <progress aria-label={title + '已完成'} max={total || 1} value={complete} />
                  <small>
                    待处理 {pending.toLocaleString()} ·{' '}
                    <span className={failed ? 'hasFailures' : ''}>失败 {failed.toLocaleString()}</span>
                  </small>
                </div>
              ))}
            </div>
          )}
          <button
            className="soft"
            disabled={!!scanning || remaining > 0}
            onClick={() => {
              toggle(false)
              scan()
            }}
          >
            <RefreshCw size={15} />
            {scanning ? '正在扫描…' : remaining ? '重新扫描（' + remaining + ' 秒）' : '重新扫描'}
          </button>
        </div>
      )}
    </div>
  )
}

export type PriorityBatch = {
  id: number
  plugin: Plugin
  kind: Rule['kind']
  scope: 'all' | { mount: string; relative: string }
  remaining: number
  active: number
}
export function Priorities({
  plugin,
  ocr,
  ai,
  store,
}: {
  ocr: Ocr
  ai: Inference
  plugin: Plugin
  store: ReturnType<typeof useFolders>
}) {
  const groups = ocr.status?.priority?.filter((b) => b.plugin === plugin) ?? []
  const [pending, busy] = useState(false)
  const [notice, report] = useState('')
  async function change(id: number, action: 'top' | 'normal') {
    if (pending) return
    busy(true)
    report('')
    try {
      const response = await operation('priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      })
      if (response.status === 401) return ocr.lock()
      if (response.status === 409) report('该批任务已结束或顺序已变化，正在刷新。')
      else if (!response.ok) throw Error()
    } catch {
      report('未能调整顺序，请稍后重试。')
    } finally {
      ocr.refresh()
      busy(false)
    }
  }
  if (!groups.length && !notice) return null
  return (
    <section className="priorityList" aria-label="优先文件夹">
      <h2>
        <ListOrdered size={19} />
        优先文件夹{groups.length > 0 && <small>{groups.length} 批</small>}
      </h2>
      {groups.map(({ id, scope, plugin, kind, remaining, active }, index) => {
        const name =
          scope === 'all'
            ? '整个图库'
            : [store.folders.find((f) => f.id === scope.mount)?.name ?? '图库文件夹', scope.relative]
                .filter(Boolean)
                .join(' / ')
        const control =
          plugin === 'onepic.scenes'
            ? ai.scenes
            : plugin === 'onepic.duplicates'
              ? ai.duplicates
              : plugin === 'onepic.video'
                ? ai.clips
                : plugin === 'onepic.vision'
                  ? ai
                  : null
        const status = control ? control.status : ocr.status
        const state = status?.suspended
          ? '已暂停'
          : status?.waiting || (control && !control.status?.online)
            ? '等待连接'
            : active
              ? '已调度'
              : '排队中'
        return (
          <div className="priorityRow" key={id}>
            <span>{index + 1}</span>
            <div>
              <strong>{name}</strong>
              <small>
                {{ all: '照片和视频', photo: '照片', video: '视频' }[kind]} · {state} · 剩余 {remaining} 项
              </small>
            </div>
            <div>
              {index > 0 && (
                <button className="textBtn" disabled={pending} onClick={() => change(id, 'top')}>
                  <ArrowUpToLine size={14} />
                  置顶
                </button>
              )}
              <button className="textBtn" disabled={pending} onClick={() => change(id, 'normal')}>
                恢复普通
              </button>
            </div>
          </div>
        )
      })}
      {groups.length > 0 && <p>正在处理的照片或视频帧会先完成。加急也遵守资源限制，暂停的插件需手动恢复。</p>}
      {notice && <small role="status">{notice}</small>}
    </section>
  )
}
