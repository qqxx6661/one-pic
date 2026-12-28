import type { VisionControl } from './Inference'
import { useEffect, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import type { Choice, useFolders } from './Folders'
import type { Ocr, Rule, Scope, Manage } from './Ocr'

const size = (n: number) => (n < 1048576 ? (n / 1024).toFixed(0) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB')
const kinds = { all: '照片和视频', photo: '仅照片', video: '仅视频' }
type Folder = Exclude<Scope, 'all'>
type Store = ReturnType<typeof useFolders>
export function Batch({ ocr, store, vision }: { ocr: Ocr; store: Store; vision?: VisionControl }) {
  const { photos } = ocr.status ?? {}
  const mediaKind = vision?.video ? 'video' : 'photo'
  const waiting = vision ? vision.status?.waiting : ocr.status?.waiting
  const { counts, suspended } = vision?.status ?? ocr.status ?? {}
  const [again, setAgain] = useState(false)
  const roots = store.folders.flatMap((f) =>
    f.mode
      ? (f.selection ?? [])
          .filter((c) => !c.unavailable && c.token)
          .map((c) => ({ mount: f.id, relative: c.relative, token: c.token! }))
      : [],
  )
  const name = (folder: Scope) =>
    folder === 'all'
      ? '整个图库'
      : [store.folders.find((f) => f.id === folder.mount)?.name, folder.relative].filter(Boolean).join(' / ')
  const [trail, setTrail] = useState<Folder[]>([])
  const [children, setChildren] = useState<Choice[]>([])
  const [after, setAfter] = useState('')
  const [more, setMore] = useState('')
  const [folderError, setFolderError] = useState(false)
  const [kind, choose] = useState<Rule['kind']>(photos ? 'all' : 'video')
  const upgrade = !vision && !!ocr.status?.enhanced && kind === 'photo' && again
  const [pending, busy] = useState(false)
  const [message, report] = useState('')
  const [plan, setPlan] = useState<{
    count: number
    pending: number
    estimateBytes: number
    videos?: number
    total: number
    stored: number
  }>()
  const count = plan?.count
  const [version, refresh] = useState(0)
  const folder = trail.at(-1)
  const scope = folder ?? 'all'
  const jobCount = Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0)
  const queued = counts?.queued ?? 0
  const active = !!(queued || counts?.running)
  useEffect(() => {
    if (!folder) return
    const controller = new AbortController()
    setFolderError(false)
    store
      .browse(folder.mount, { relative: folder.relative, after }, controller.signal)
      .then((page) => {
        if (!page || controller.signal.aborted) return
        if (page.current.token !== folder.token) throw Error()
        setChildren((prev) => (after ? [...prev, ...page.entries] : page.entries))
        setMore(page.after ?? '')
      })
      .catch(() => {
        if (!controller.signal.aborted) setFolderError(true)
      })
    return () => controller.abort()
  }, [folder, after])
  useEffect(() => {
    const controller = new AbortController()
    setPlan(undefined)
    const request = vision
      ? vision.batch({ action: 'plan', scope }, controller.signal)
      : ocr.batch({ action: 'plan', scope, kind, upgrade }, controller.signal)
    request
      .then((data) => {
        if (!controller.signal.aborted) setPlan(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) report('无法核对范围，请重新扫描。')
      })
    return () => controller.abort()
  }, [scope, kind, version, jobCount, active, upgrade, ocr.status?.backgroundRevision])
  function select(next: Folder[]) {
    setTrail(next)
    setChildren([])
    setAfter('')
    setMore('')
    setFolderError(false)
    report('')
    setPlan(undefined)
  }
  async function start(priority?: boolean) {
    busy(true)
    try {
      const result = vision
        ? await vision.batch({ action: 'start', scope, priority })
        : await ocr.batch({ action: 'start', scope, kind, upgrade, priority })
      report(
        (priority
          ? '已优先安排 ' + result.prioritized + ' 项，其中新增 ' + result.added + ' 项。'
          : '已加入 ' + result.added + ' 项。') + (suspended ? '恢复后继续处理。' : ''),
      )
      refresh((n) => n + 1)
    } catch {
      report('操作失败，请核对文件夹并重新扫描。')
    } finally {
      busy(false)
    }
  }
  async function manage(action: Manage['action']) {
    if (!plan || pending || upgrade) return
    const label = vision?.scene
      ? '视频分段时间点'
      : vision?.duplicate
        ? '照片指纹'
        : vision
          ? '画面索引'
          : '文字索引及命中小图'
    const range = name(scope) + ' · ' + (vision ? kinds[mediaKind] : kinds[kind])
    const rebuild = action === 'rebuild'
    if (
      !window.confirm(
        range +
          '（含子文件夹）\n清除 ' +
          plan.stored +
          ' 项任务、' +
          label +
          '和进度？' +
          (rebuild ? '将重新排队 ' + plan.total + ' 项，原来单独暂停的项目也会重新排队。' : '') +
          '原件保留。此操作无法撤销。',
      )
    )
      return
    busy(true)
    try {
      const command: Manage & { scope: Scope } = {
        action,
        confirm: action,
        scope,
        stored: plan.stored,
        total: plan.total,
      }
      const result = vision ? await vision.batch(command) : await ocr.batch({ ...command, kind })
      report(
        '已清除 ' +
          result.removed +
          ' 项。' +
          (rebuild ? '重新排队 ' + result.added + ' 项。' : '数据库将复用空余空间。'),
      )
    } catch {
      report('未能更新索引，请重新核对范围和项目数。')
    } finally {
      setPlan(undefined)
      refresh((n) => n + 1)
      busy(false)
    }
  }
  return (
    <div className="batch">
      <div className="batchStart">
        {(count === undefined || count > 0 || !!plan?.pending) && (
          <button
            className="primary"
            disabled={pending || count === undefined || !count || folderError}
            onClick={() => start()}
          >
            <Play size={15} />
            {pending
              ? '正在提交…'
              : count === 0
                ? '已在队列中'
                : (upgrade ? '增强重识别' : '补齐未处理') + (count !== undefined ? ' · ' + count + ' 项' : '')}
          </button>
        )}
        {(suspended || !!queued || !!counts?.running) && (
          <button
            className="soft"
            disabled={pending || vision?.pending}
            onClick={() => (vision ? vision.change(suspended ? 'resume' : 'pause') : ocr.suspend(!suspended))}
          >
            {suspended ? <Play size={15} /> : <Pause size={15} />}
            {suspended ? '恢复队列' : '暂停队列'}
          </button>
        )}
        {!upgrade && !!plan?.stored && (
          <button
            className="soft"
            disabled={pending || folderError || (!!vision && !vision.status?.online)}
            onClick={() => manage('rebuild')}
          >
            {folder ? '重新索引此目录' : '重新索引全部'}
          </button>
        )}
        {(!!queued || !!counts?.running || !!counts?.paused) && (
          <small>
            排队 {queued} · 运行中 {counts?.running ?? 0}
            {!!counts?.paused && ' · 单项暂停 ' + counts.paused}
          </small>
        )}
      </div>
      {folder && (
        <div className="scopeLine">
          <span>当前范围：{name(folder)} · 包含子文件夹</span>
          <button className="textBtn" disabled={pending} onClick={() => select([])}>
            恢复整个图库
          </button>
        </div>
      )}
      {waiting && !suspended && <small role="status">等待本地推理服务，连接后自动继续。</small>}
      {message && <small role="status">{message}</small>}
      <details className="manageIndex">
        <summary>
          高级选项 · 按目录范围与索引清理
          {folder ? `（当前：${name(folder)}）` : ''}
        </summary>
        <div className="batchFields">
          <label>
            {vision?.scene
              ? '视频分段范围'
              : vision?.duplicate
                ? '查重范围'
                : vision
                  ? vision.video
                    ? '视频索引范围'
                    : '照片索引范围'
                  : '识别范围'}
            <select
              disabled={pending}
              value={folder?.token ?? ''}
              onChange={(e) => select(roots.filter((f) => f.token === e.target.value))}
            >
              <option value="">整个图库</option>
              {roots.map((f) => (
                <option key={f.token} value={f.token}>
                  {name(f)}
                </option>
              ))}
              {trail.length > 1 && folder && <option value={folder.token}>{name(folder)}</option>}
            </select>
          </label>
          {folder && children.length > 0 && (
            <label>
              缩小范围
              <select
                aria-label={vision ? (vision.video ? '视频索引子文件夹' : '照片索引子文件夹') : '选择子文件夹'}
                value=""
                disabled={pending}
                onChange={(e) => {
                  const child = children.find((c) => c.token === e.target.value)
                  if (child?.token)
                    select([...trail, { mount: folder.mount, relative: child.relative, token: child.token }])
                }}
              >
                <option value="">包含所有子文件夹</option>
                {children.map((c) => (
                  <option key={c.relative} value={c.token} disabled={!c.token}>
                    {c.relative.split('/').at(-1)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {photos && !vision && (
            <label>
              媒体类型
              <select
                disabled={pending}
                value={kind}
                onChange={(e) => {
                  setAgain(false)
                  setPlan(undefined)
                  choose(e.target.value as Rule['kind'])
                  report('')
                }}
              >
                {Object.entries(kinds).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {folder && (
          <div className="scopeLine">
            <span>{name(folder)} · 包含子文件夹</span>
            {trail.length > 1 && (
              <button className="textBtn" disabled={pending} onClick={() => select(trail.slice(0, -1))}>
                上一级
              </button>
            )}
            {more && (
              <button className="textBtn" disabled={pending} onClick={() => setAfter(more)}>
                更多文件夹
              </button>
            )}
          </div>
        )}
        {folderError && <p role="alert">无法读取子目录，请检查文件夹。</p>}
        {!vision && ocr.status?.enhanced && kind === 'photo' && (
          <label className="batchAuto">
            <input
              type="checkbox"
              checked={upgrade}
              disabled={pending}
              onChange={(e) => {
                setAgain(e.target.checked)
                report('')
                setPlan(undefined)
              }}
            />
            只重新识别已用轻量模式完成的照片
          </label>
        )}
        {plan && plan.count > 0 && (
          <small className="estimate">
            {vision ? (
              vision.scene ? (
                'CPU 分段，只保存时间点，不生成视频副本。'
              ) : vision.video ? (
                '每 5 秒采样一次，每分钟视频约增加 36 KiB 索引。'
              ) : (
                (vision.duplicate ? '照片指纹预计最多增加 ' : '画面索引预计增加 ') +
                size(plan.estimateBytes) +
                '。'
              )
            ) : (
              <>
                {plan.estimateBytes > 0 ? '照片文字按每张估算，约 ' + size(plan.estimateBytes) + '。' : ''}
                {!!plan.videos &&
                  '视频共 ' + plan.videos + ' 个，按每分钟 30 个不同文字画面估算约 720 KiB / 分钟。'}
              </>
            )}{' '}
            不含数据库开销。
          </small>
        )}
        <div className="batchStart">
          {folder && !upgrade && plan && (plan.count > 0 || plan.pending > 0) && (
            <button className="soft prioritize" disabled={pending || folderError} onClick={() => start(true)}>
              优先处理此文件夹
            </button>
          )}
          {!upgrade && !!plan?.stored && (
            <button
              className="textBtn removeIndex"
              disabled={pending || folderError}
              onClick={() => manage('clear')}
            >
              清除当前范围索引（{plan.stored} 项）
            </button>
          )}
        </div>
      </details>
    </div>
  )
}
