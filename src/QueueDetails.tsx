import { operation } from './operations'
import { useState, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { Inference } from './Inference'
import type { Ocr } from './Ocr'
import type { Plugin } from './queueSummary'
import { type Media } from './library'
import { Poster } from './Previews'

async function request<T>(path: string, data: object, lock: () => void, signal?: AbortSignal): Promise<T> {
  const res = await operation(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  })
  if (res.status === 401) lock()
  if (!res.ok) throw Error()
  return res.json()
}

const causes: Record<string, string> = {
  legacy: '旧版未记录原因，重试后可更新。',
  permission: '没有读取权限，请检查挂载和文件权限。',
  read: '读取中断，请检查磁盘或网络挂载。',
  decode: '无法解码画面，请检查文件是否损坏或格式是否支持。',
  changed: '文件已变更或不可用，请重新扫描。',
  duration: '无法确认视频时长，请检查原视频能否完整播放。',
  model: '推理返回异常，请检查本地推理容器。',
  ocr: '文字识别异常，请检查识别插件及语言资源。',
  timeout: '处理超时，可在负载较低时重试。',
  space: '存储空间不足，请检查应用数据卷。',
  memory: '可用内存不足，建议切换低占用模式。',
  unknown: '未能确定原因，请检查原件并重试。',
}
type Failures = { items: { id: string; folder: string; name: string; cause: string }[]; more: boolean }

export function FailureList({
  plugin,
  count,
  ocr,
  ai,
  disabled,
}: {
  plugin: Plugin
  count: number
  ocr: Ocr
  ai: Inference
  disabled: boolean
}) {
  const [offset, jump] = useState(0)
  const [result, set] = useState<Failures>()
  const [pending, wait] = useState(false)
  const [error, warn] = useState('')
  const [revision, reload] = useState(0)
  const lock = ocr.lock
  useEffect(() => {
    if (offset >= count && offset > 0) {
      jump(0)
      return
    }
    const abort = new AbortController()
    set(undefined)
    request<Failures>('tasks/failures', { action: 'list', plugin, offset }, lock, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) set(data)
      })
      .catch(() => {
        if (!abort.signal.aborted) warn('读取失败记录时出错，请重新展开插件。')
      })
    return () => abort.abort()
  }, [offset, count, plugin, revision, lock, ocr.status?.backgroundRevision])
  async function retry(id?: string) {
    if (pending || disabled) return
    wait(true)
    warn('')
    try {
      await request('tasks/failures', { plugin, action: id ? 'retry' : 'retryAll', id }, lock)
      ai.refresh()
      ocr.refresh()
      reload((v) => v + 1)
    } catch {
      warn('重试未提交，请确认插件可用后再试。')
    } finally {
      wait(false)
    }
  }
  return (
    <section className="failureList" aria-label="失败详情">
      <div className="row">
        <strong>失败详情 · {count.toLocaleString()} 项</strong>
        <button className="textBtn" disabled={disabled || pending} onClick={() => retry()}>
          <RefreshCw size={14} />
          重试全部失败项
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {result?.items.map((item) => (
        <div className="failureItem" key={item.id}>
          <div>
            <strong>
              {item.folder} / {item.name}
            </strong>
            <p>{causes[item.cause] ?? causes.unknown}</p>
          </div>
          <button className="soft" disabled={disabled || pending} onClick={() => retry(item.id)}>
            重试
          </button>
        </div>
      ))}
      {(offset > 0 || result?.more) && (
        <div className="row">
          <button className="textBtn" disabled={!offset || pending} onClick={() => jump(offset - 10)}>
            上一页
          </button>
          <small>第 {offset / 10 + 1} 页</small>
          <button className="textBtn" disabled={!result?.more || pending} onClick={() => jump(offset + 10)}>
            下一页
          </button>
        </div>
      )}
      <small>只将本插件的失败项重新排队。手动暂停会保留。</small>
    </section>
  )
}

type LiveStatus =
  | 'none'
  | 'complete_match'
  | 'motion_match'
  | 'motion_differs'
  | 'motion_partial'
  | 'motion_unknown'
type LiveSummary = {
  total: number
  liveCount: number
  missingCount: number
  unknownCount: number
  distinctMotions: number
  motionStatus: Exclude<LiveStatus, 'complete_match'>
}
type Group = {
  total: number
  page: number
  offset: number
  count: number
  items: Media[]
  pairingExample?: string[]
  liveStatus?: LiveStatus
  liveSummary?: LiveSummary
  visualExact?: boolean
  matchKind?: 'visual_exact' | 'similar'
}
function liveMessage(exact: boolean, status?: LiveStatus, summary?: LiveSummary) {
  if (!status || status === 'none') return ''
  const liveCount = summary?.liveCount ?? 0
  const missingCount = summary?.missingCount ?? 0
  const unknownCount = summary?.unknownCount ?? 0
  const distinctMotions = summary?.distinctMotions ?? 0
  const prefix = exact ? '静态原片相同，' : '静态原片文件内容不同，'
  if (status === 'complete_match')
    return `全组实况整套一致（静态原片与全部 ${liveCount || ''} 段配套视频均已验证相同）`
  if (status === 'motion_match')
    return `${prefix}全组 ${liveCount || ''} 段配套实况视频相同（请核对静态原片）`
  if (status === 'motion_differs')
    return `${prefix}全组配套实况视频存在差异${distinctMotions > 1 ? `（至少 ${distinctMotions} 个不同版本）` : ''}`
  if (status === 'motion_partial')
    return `${prefix}全组有 ${liveCount} 张含实况视频、${missingCount} 张缺少配套视频${distinctMotions > 1 ? `（实况视频至少 ${distinctMotions} 个版本）` : ''}`
  if (status === 'motion_unknown')
    return `${prefix}全组含 ${liveCount} 张实况照片${unknownCount ? `，其中 ${unknownCount} 段配套视频尚未完成比对` : '，配套视频尚未完成比对'}`
  return ''
}
export function Comparisons({
  target,
  clearTarget,
  ocr,
  open,
  total,
  complete,
  unqueued,
  pending,
  failed,
  active,
}: {
  ocr: Ocr
  open: (item: Media, items: Media[]) => void
  target?: { item: Media; exact: boolean }
  clearTarget: () => void
  total: number
  complete: number
  unqueued: number
  pending: number
  failed: number
  active: boolean
}) {
  const [kind, choose] = useState(target && !target.exact ? 'similar' : 'exact')
  const box = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!target) return
    const frame = requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [target])
  const [page, jump] = useState(0)
  const [offset, move] = useState(0)
  const [result, set] = useState<Group>()
  const [revision, refresh] = useState(0)
  const [error, warn] = useState(false)
  const lock = ocr.lock
  function go(p: number, o = 0) {
    jump(p)
    move(o)
    set(undefined)
    refresh((n) => n + 1)
  }
  // Refresh on completion or explicit request, not on every indexed file.
  const ready = active ? null : complete
  useEffect(() => {
    const abort = new AbortController()
    warn(false)
    request<Group>(
      'duplicates/groups',
      { kind, page, offset, anchor: target && { id: target.item.id, version: target.item.version } },
      lock,
      abort.signal,
    )
      .then((data) => {
        if (!abort.signal.aborted) set(data)
      })
      .catch(() => {
        if (!abort.signal.aborted) warn(true)
      })
    return () => abort.abort()
  }, [target, kind, page, offset, revision, lock, ready, ocr.status?.backgroundRevision])
  const exact = kind === 'exact'
  return (
    <section className="comparePhotos" aria-label="查重结果" ref={box}>
      {target && (
        <div className="targetPhoto">
          <strong>当前照片 · {target.item.title}</strong>
          <button className="textBtn" onClick={clearTarget}>
            查看全部分组
          </button>
        </div>
      )}
      {target && <p>打开照片核对后，可将允许写入的原件移入回收站。只读目录和实况原件受保护。</p>}
      <div className="row">
        <div className="compareTabs">
          {['exact', 'similar'].map((k) => (
            <button
              key={k}
              aria-pressed={kind === k}
              onClick={() => {
                choose(k)
                go(0)
              }}
            >
              {k === 'exact' ? '完全重复' : '画面相似'}
            </button>
          ))}
        </div>
        <button className="textBtn" onClick={() => go(result?.page ?? 0)}>
          <RefreshCw size={14} />
          刷新结果
        </button>
      </div>
      <p>
        {exact
          ? '文件内容相同。实况照片会分别标注整套一致、视频不同或缺失。'
          : '画面一致或相近的候选照片，每种文件内容只展示一个副本。请打开原片核对。'}
      </p>
      {!target && (
        <p className="comparisonCoverage">
          已检测 {complete.toLocaleString()} / {total.toLocaleString()} 张照片
          {unqueued ? ` · 未加入 ${unqueued.toLocaleString()}` : ''}
          {pending - unqueued > 0 ? ` · 排队中 ${(pending - unqueued).toLocaleString()}` : ''}
          {failed ? ` · 失败 ${failed.toLocaleString()}` : ''}
        </p>
      )}
      {error ? (
        <p role="alert">未能读取比对结果，请刷新重试。</p>
      ) : !result ? (
        <p>正在读取…</p>
      ) : !result.total ? (
        <p className="comparisonEmpty">
          {target
            ? '当前照片在此分类没有匹配，或原文件已变更。'
            : !complete && unqueued > 0
              ? '尚未检测历史照片。安装插件不会自动补齐旧库，请在下方按目录小批加入或一次补齐。'
              : !complete
                ? '加入照片后可在这里查看结果。'
                : active
                  ? '已检测的照片中暂未发现匹配，后台仍在处理中。'
                  : unqueued > 0
                    ? `已检测的 ${complete.toLocaleString()} 张照片中没有匹配，另有 ${unqueued.toLocaleString()} 张旧库照片尚未加入检测。`
                    : `全部 ${complete.toLocaleString()} 张可检测照片均已比对，没有发现匹配。`}
        </p>
      ) : (
        <>
          <div className="row">
            <strong>
              第 {result.page + 1} / {result.total} 组 · {result.count} 张
              {!exact && result.visualExact ? ' · 画面指纹一致（请核对原片）' : ''}
            </strong>
            {!target && (
              <div className="comparePager">
                <button className="textBtn" disabled={!result.page} onClick={() => go(result.page - 1)}>
                  <ChevronLeft size={16} />
                  上一组
                </button>
                <button
                  className="textBtn"
                  disabled={result.page + 1 >= result.total}
                  onClick={() => go(result.page + 1)}
                >
                  下一组
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </div>
          {result.pairingExample && (
            <details className="comparisonLiveNote">
              <summary>实况照片有多个版本时怎样配对？</summary>
              同一文件夹中，若同一个 Apple 标识只对应以下三个文件，
              {result.pairingExample[0]} 与 {result.pairingExample[1]} 配对，
              {result.pairingExample[2]} 仍可单独查看。仅文件名相同不会配对。
            </details>
          )}
          {liveMessage(exact, result.liveStatus, result.liveSummary) && (
            <p className="comparisonLiveNote">{liveMessage(exact, result.liveStatus, result.liveSummary)}</p>
          )}
          <div className="comparisonGrid">
            {result.items.map((m) => (
              <button key={m.id} onClick={() => open(m, result.items)}>
                <span>{m.poster ? <Poster url={m.poster} /> : '打开原片'}</span>
                <strong>{m.title}</strong>
                <small>
                  {m.folder} / {m.relativeName}
                </small>
                <small>
                  {m.bytes === undefined
                    ? null
                    : m.bytes < 1048576
                      ? Math.ceil(m.bytes / 1024) + ' KiB'
                      : (m.bytes / 1048576).toFixed(2) + ' MiB'}
                  {m.live ? ' · 实况' : ''}
                </small>
              </button>
            ))}
          </div>
          {result.count > 8 && (
            <div className="row">
              <button
                className="textBtn"
                disabled={!result.offset}
                onClick={() => go(result.page, result.offset - 8)}
              >
                上一页
              </button>
              <span>
                {result.offset + 1} – {result.offset + result.items.length} / {result.count}
              </span>
              <button
                className="textBtn"
                disabled={result.offset + 8 >= result.count}
                onClick={() => go(result.page, result.offset + 8)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
