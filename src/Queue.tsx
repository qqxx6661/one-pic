import { useEffect, useRef, useState } from 'react'
import { ArrowUpToLine, ChevronDown, CircleAlert, CircleCheck, ListOrdered, RefreshCw } from 'lucide-react'
import { showcase } from './library'
import type { Ocr, Rule } from './Ocr'
import type { Inference } from './Inference'
import type { useFolders } from './Folders'

export type SyncInfo = {
  previews?: 'off' | 'paused' | 'idle' | 'demand'
  at: number | null
  serverTime: number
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
  ocr,
  ai,
  tasks,
}: {
  ocr: Ocr
  ai: Inference
  tasks: () => void
  state?: SyncInfo
  busy: boolean
  photos: number
  videos: number
  scan: () => void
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
  const automatic = [
    ocr.status?.automatic && '画面文字',
    ai.status?.automatic && '照片画面检索',
    ai.clips.status?.automatic && '视频画面检索',
  ].filter(Boolean)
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
        <Icon size={17} color={failed ? '#b84929' : scanning ? 'var(--blue)' : '#168569'} />
        <span>
          <span>{label}</span>
          <small>{totals}</small>
        </span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="syncDetails">
          <strong>{totals}</strong>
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
          <div className="syncRules">
            <strong>新文件如何处理</strong>
            {state?.previews && (
              <p>
                缩略图 ·{' '}
                {
                  { off: '未安装', paused: '已暂停', idle: '空闲时预先生成', demand: '浏览时生成' }[
                    state.previews
                  ]
                }
              </p>
            )}
            <p>
              {!ocr.status || !ai.status
                ? '正在读取规则…'
                : automatic.length
                  ? '符合范围时自动排队 · ' + automatic.join('、')
                  : '文字与画面检索未开启自动加入'}
            </p>
            <button
              className="textBtn"
              onClick={() => {
                toggle(false)
                tasks()
              }}
            >
              在任务中心查看规则与进度
            </button>
          </div>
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
  plugin: 'onepic.ocr' | 'onepic.vision' | 'onepic.video'
  kind: Rule['kind']
  scope: 'all' | { mount: string; relative: string }
  remaining: number
  active: number
}
export function Priorities({
  ocr,
  ai,
  store,
}: {
  ocr: Ocr
  ai: Inference
  store: ReturnType<typeof useFolders>
}) {
  const groups = ocr.status?.priority ?? []
  const [pending, busy] = useState(false)
  const [notice, report] = useState('')
  async function change(id: number, action: 'top' | 'normal') {
    if (showcase || pending) return
    busy(true)
    report('')
    try {
      const response = await fetch('/api/v1/priority', {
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
  return (
    <section className="priorityList" aria-label="优先队列">
      <h2>
        <ListOrdered size={19} />
        优先队列{groups.length > 0 && <small>{groups.length} 批</small>}
      </h2>
      <p>
        在下方选好插件和文件夹，点「优先处理」即可把新任务和已排队的任务提到最前。只影响这一次，后续自动加入的文件按普通顺序处理。
      </p>
      {groups.map(({ id, scope, plugin, kind, remaining, active }, index) => {
        const name =
          scope === 'all'
            ? '整个图库'
            : [store.folders.find((f) => f.id === scope.mount)?.name ?? '图库文件夹', scope.relative]
                .filter(Boolean)
                .join(' / ')
        const control = plugin === 'onepic.video' ? ai.clips : plugin === 'onepic.vision' ? ai : null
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
              <strong>
                {control?.title ?? '画面文字 · ' + { all: '照片和视频', photo: '照片', video: '视频' }[kind]}
              </strong>
              <small>
                {name} · {state} · 剩余 {remaining} 项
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
