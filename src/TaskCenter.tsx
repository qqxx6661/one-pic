import { operation } from './operations'
import { useState, type ReactNode } from 'react'
import { Comparisons, FailureList } from './QueueDetails'
import { type Media } from './library'
import {
  Copy,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Film,
  Images,
  Play,
  ScanFace,
  ScanText,
  Clapperboard,
} from 'lucide-react'
import { Batch } from './Batch'
import { Disclosure } from './Disclosure'
import { PeoplePanel } from './People'
import type { useFolders } from './Folders'
import type { Inference } from './Inference'
import type { Ocr } from './Ocr'
import { Priorities } from './Queue'
import { remaining, queueRows, type QueueRow, type Plugin } from './queueSummary'

export type TaskPanel = 'text' | 'photo' | 'video' | 'duplicates' | 'scenes' | 'faces'
export type QueueOptions = {
  open: (item: Media, items: Media[]) => void
  photos: number
  videos: number
  ocr: Ocr
  store: ReturnType<typeof useFolders>
  compareTarget?: { item: Media; exact: boolean }
  clearTarget: () => void
  panel?: TaskPanel
  select: (key?: TaskPanel) => void
  search: () => void
  openPeople?: (personId?: number) => void
}
type Props = QueueOptions & {
  ai: Inference
  settings: (row: QueueRow) => ReactNode
  children: ReactNode
}

export function TaskCenter({
  open,
  photos,
  videos,
  ocr,
  ai,
  store,
  panel,
  compareTarget,
  clearTarget,
  select,
  search,
  openPeople,
  settings,
  children,
}: Props) {
  const [resuming, busy] = useState(false)
  const [resumeError, report] = useState('')
  const indexes = [ai, ai.clips, ai.faces, ai.duplicates, ai.scenes].filter(
    (control) => control.status?.installed,
  )
  const text = !!ocr.status?.engine
  const paused = indexes.filter((control) => control.status?.configured && control.status.suspended)
  const resumeText = text && ocr.status?.suspended
  const pausedCount = paused.length + Number(!!resumeText)
  const hold = ocr.status?.hold
  const rows = queueRows(ocr, ai, photos, videos)
  const policy = ocr.status?.policy
  const [editing, edit] = useState(false)
  const [saving, save] = useState(false)
  const [message, notify] = useState('')
  const fillable = rows.filter((row) => row.unqueued && (!row.index || row.index.status?.configured))
  const missing = fillable.reduce((sum, row) => sum + row.unqueued, 0)

  async function update(
    data: { action: 'order'; order: Plugin[] } | { action: 'automatic'; enabled: boolean },
  ) {
    if (saving) return
    save(true)
    notify('')
    try {
      const res = await operation('priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (res.status === 401) return ocr.lock()
      if (!res.ok) throw Error()
      ocr.refresh()
    } catch {
      notify('未能保存队列设置，请稍后重试。')
    } finally {
      save(false)
    }
  }
  function move(i: number, offset: number) {
    if (!policy) return
    // Keep uninstalled plugins in their slots.
    const order = [...policy.order]
    const from = order.indexOf(rows[i].plugin),
      to = order.indexOf(rows[i + offset].plugin)
    ;[order[from], order[to]] = [order[to], order[from]]
    void update({ action: 'order', order })
  }
  async function fill() {
    if (!missing || saving) return
    save(true)
    notify('')
    let added = 0
    const errors: string[] = []
    for (const row of fillable) {
      try {
        const result = row.index
          ? await row.index.batch({ action: 'start', scope: 'all' })
          : await ocr.batch({ action: 'start', scope: 'all', kind: ocr.status?.photos ? 'all' : 'video' })
        added += result.added
      } catch {
        errors.push(row.title)
      }
    }
    notify('已补入 ' + added + ' 项任务。' + (errors.length ? errors.join('、') + '未能补入，请重试。' : ''))
    save(false)
  }

  async function resume() {
    busy(true)
    report('')
    const errors: string[] = []
    try {
      // Each response contains both indexes. Apply the updates in order.
      for (const control of paused) {
        if (!(await control.change('resume'))) errors.push(control.title)
      }
      if (resumeText && !(await ocr.suspend(false))) errors.push('画面文字')
      if (errors.length) report(errors.join('、') + '未能恢复，请检查连接后重试。')
    } finally {
      busy(false)
    }
  }
  function row(item: QueueRow, position: number) {
    const { key, plugin, title, index, status, tone, total, complete, pending, failed, unqueued, pace } = item
    if (editing && rows.length > 1)
      return (
        <div className="orderRow" key={plugin}>
          <span>{position + 1}</span>
          <strong>{title}</strong>
          <button
            aria-label={'上移' + title}
            disabled={saving || position === 0}
            onClick={() => move(position, -1)}
          >
            <ArrowUp size={17} />
          </button>
          <button
            aria-label={'下移' + title}
            disabled={saving || position === rows.length - 1}
            onClick={() => move(position, 1)}
          >
            <ArrowDown size={17} />
          </button>
        </div>
      )
    const current = index?.status?.current
    return (
      <Disclosure
        key={key}
        title={title}
        icon={
          index?.scene
            ? Clapperboard
            : index?.duplicate
              ? Copy
              : index?.face
                ? ScanFace
                : index
                  ? index.video
                    ? Film
                    : Images
                  : ScanText
        }
        color={index ? 'blue' : 'green'}
        status={status}
        tone={tone}
        summary={
          <>
            <span className="queueCounts">
              <span>
                总数 <b>{total.toLocaleString()}</b>
              </span>
              <span>
                已完成 <b>{complete.toLocaleString()}</b>
              </span>
              <span>
                待处理 <b>{pending.toLocaleString()}</b>
              </span>
              <span className={failed ? 'hasFailures' : ''}>
                失败 <b>{failed.toLocaleString()}</b>
              </span>
            </span>
            {tone === 'busy' && (
              <span className="queueSpeed">
                {pace
                  ? pace.hourly.toLocaleString() + ' 项/小时 · 已入队任务预计还需 ' + remaining(pace.seconds)
                  : '正在估算处理速度…'}
              </span>
            )}
          </>
        }
        expanded={panel === key}
        onToggle={(open) => select(open ? key : undefined)}
      >
        {settings(item)}
        {tone === 'busy' && (
          <p>
            {pace
              ? '按最近完成的 ' + pace.samples + ' 项估算，视频长度和其他插件的负载会影响结果。'
              : '完成两项后估算排队和处理中的任务用时。'}
          </p>
        )}
        {!!failed && (
          <FailureList
            plugin={plugin}
            count={failed}
            ai={ai}
            ocr={ocr}
            disabled={!!index && !index.status?.configured}
          />
        )}
        <Priorities plugin={plugin} ocr={ocr} ai={ai} store={store} />
        {!!unqueued && (!index || index.status?.configured) && (
          <p>待处理中有 {unqueued.toLocaleString()} 项尚未入队，点击「补齐未处理」即可为整个图库入队。</p>
        )}
        {index && !index.status?.configured ? (
          <p>请在部署时启用本地推理容器，原有索引和队列已保留。</p>
        ) : index?.scene ? (
          <div className="indexTasks">
            <p>
              每 8 秒保存一次分段进度。处理后，在视频详情的「时间轴」查看各镜头。
              {current?.durationMs
                ? ' 当前视频已检测 ' +
                  Math.round((current.coveredMs ?? 0) / 1000) +
                  ' / ' +
                  Math.ceil(current.durationMs / 1000) +
                  ' 秒'
                : ''}
            </p>
            <Batch ocr={ocr} store={store} vision={index} />
          </div>
        ) : index?.face ? (
          <div className="indexTasks">
            <PeoplePanel open={open} compact onOpenFullPage={openPeople} />
            <Batch ocr={ocr} store={store} vision={index} />
          </div>
        ) : index?.duplicate ? (
          <div className="indexTasks">
            <Comparisons
              key={compareTarget?.item.id}
              target={compareTarget}
              clearTarget={clearTarget}
              ocr={ocr}
              open={open}
              total={total}
              complete={complete}
              unqueued={unqueued}
              pending={pending}
              failed={failed}
              active={tone === 'busy'}
            />
            <Batch ocr={ocr} store={store} vision={index} />
          </div>
        ) : !index ? (
          children
        ) : (
          <div className="indexTasks">
            <div className="row">
              <p>
                {index.video ? '视频每 5 秒采样一次。' : '在本地为照片建立索引。'}
                {current?.durationMs
                  ? ' 当前视频 ' +
                    current.done +
                    ' / ' +
                    Math.ceil(current.durationMs / (index.status?.stepMs ?? 5000)) +
                    ' 帧'
                  : ''}
              </p>
              <button className="textBtn" onClick={search}>
                搜索画面
              </button>
            </div>
            <Batch ocr={ocr} store={store} vision={index} />
          </div>
        )}
      </Disclosure>
    )
  }
  return (
    <section className="queueCenter" aria-label="处理任务">
      {policy && (
        <div className="queueNote queuePolicy">
          <div>
            <label>
              <input
                type="checkbox"
                role="switch"
                checked={policy.automatic}
                disabled={saving}
                onChange={(e) => update({ action: 'automatic', enabled: e.target.checked })}
              />
              扫描时自动入队
            </label>
            <p>
              {policy.automatic
                ? '扫描时自动加入新增和替换的文件。已有文件可点击「补齐」加入队列。'
                : '新增和替换内容需手动加入，已入队的任务继续处理。'}
            </p>
          </div>
          {!!missing && (
            <button className="soft" disabled={saving || ai.pending} onClick={fill}>
              补齐 {missing.toLocaleString()} 项
            </button>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {!!rows.length && (
        <div className="queueNote">
          <p>
            {ocr.status?.slots && '当前最多同时处理 ' + ocr.status.slots + ' 项。'}
            {rows.length > 1
              ? '空位优先分给排在前面的插件，正在运行的任务会继续。'
              : '展开插件可管理任务、为文件夹加急或修改设置。'}
          </p>
          {rows.length > 1 && policy && (
            <button
              className="textBtn"
              onClick={() => {
                select()
                edit(!editing)
              }}
              disabled={saving}
            >
              <ArrowUpDown size={15} />
              {editing ? '完成调整' : '调整优先级'}
            </button>
          )}
          {!!pausedCount && (
            <button className="soft" disabled={resuming || ai.pending} onClick={resume}>
              <Play size={15} />
              {resuming ? '正在恢复…' : '恢复暂停的队列 · ' + pausedCount}
            </button>
          )}
        </div>
      )}
      {editing && (
        <p className="holdNote">
          并行数量随负载调整。画面检索与增强文字识别共用推理服务，轮流计算。文件夹加急只改变该插件内的顺序。
        </p>
      )}
      {pausedCount > 0 && <p className="holdNote">恢复队列不会启动单独暂停的项目。</p>}
      {hold && (
        <p className="holdNote" role="status">
          {hold === 'disk' ? '数据卷空间不足或暂时不可用' : '可用内存不足'}，资源恢复后会自动继续。
        </p>
      )}
      {!!pausedCount && resumeError && <p role="alert">{resumeError}</p>}
      {rows.map(row)}
    </section>
  )
}
