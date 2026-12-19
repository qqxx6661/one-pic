import type { Inference } from './Inference'
import { useEffect, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import type { Choice, useFolders } from './Folders'
import type { Ocr, Rule, Scope } from './Ocr'

const kinds = { all: '照片和视频', photo: '仅照片', video: '仅视频' }
type Folder = Exclude<Scope, 'all'>
type Store = ReturnType<typeof useFolders>
export function Batch({ ocr, store, vision }: { ocr: Ocr; store: Store; vision?: Inference }) {
  const { automatic, photos } = ocr.status ?? {}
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
  const [auto, setAuto] = useState(false)
  const [pending, busy] = useState(false)
  const [message, report] = useState('')
  const [count, setCount] = useState<number>()
  const [version, refresh] = useState(0)
  const folder = trail.at(-1)
  const scope = folder ?? 'all'
  const jobCount = Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0)
  const queued = counts?.queued ?? 0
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
    setCount(undefined)
    const request = vision
      ? vision.batch({ action: 'plan', scope }, controller.signal)
      : ocr.batch({ action: 'plan', scope, kind, upgrade }, controller.signal)
    request
      .then((data) => {
        if (!controller.signal.aborted) setCount(data.count)
      })
      .catch(() => {
        if (!controller.signal.aborted) report('无法核对范围，请重新扫描。')
      })
    return () => controller.abort()
  }, [scope, kind, version, jobCount, upgrade])
  function select(next: Folder[]) {
    setTrail(next)
    setChildren([])
    setAfter('')
    setMore('')
    setFolderError(false)
    report('')
    setCount(undefined)
  }
  async function start(disable = false) {
    busy(true)
    try {
      const result = vision
        ? await vision.batch({ action: 'start', scope })
        : await ocr.batch(
            disable ? { action: 'disableAuto' } : { action: 'start', scope, kind, auto, upgrade },
          )
      report(
        disable
          ? '已关闭自动加入，已有任务保留。'
          : '已加入 ' + result.added + ' 项。' + (suspended ? '恢复识别后继续处理。' : ''),
      )
      setAuto(false)
      refresh((n) => n + 1)
    } catch {
      report('操作失败，请核对文件夹并重新扫描。')
    } finally {
      busy(false)
    }
  }
  return (
    <div className="batch">
      <div className="batchFields">
        <label>
          {vision ? '索引范围' : '识别范围'}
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
              aria-label={vision ? '索引子文件夹' : '选择子文件夹'}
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
              setAuto(false)
              report('')
              setCount(undefined)
            }}
          />
          只重新识别已用轻量模式完成的照片
        </label>
      )}
      {!vision && !upgrade && (
        <label className="batchAuto">
          <input
            type="checkbox"
            disabled={pending}
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
          />
          {automatic ? '用此范围替换自动规则' : '以后扫描时自动加入此范围的新内容'}
        </label>
      )}
      {!vision && automatic && (
        <div className="scopeLine">
          自动加入 · {name(automatic.scope)} · {kinds[automatic.kind]}
          <button disabled={pending} className="textBtn" onClick={() => start(true)}>
            关闭自动加入
          </button>
        </div>
      )}
      <div className="batchStart">
        <button
          className="primary"
          disabled={
            pending ||
            (!!vision && !vision.status?.online) ||
            count === undefined ||
            (!count && !auto) ||
            folderError
          }
          onClick={() => start()}
        >
          <Play size={15} />
          {pending
            ? '正在提交…'
            : count === 0 && auto
              ? '保存自动规则'
              : (vision ? '建立索引' : upgrade ? '增强重识别' : suspended ? '批量排队' : '批量开始') +
                (count !== undefined ? ' · ' + count + ' 项' : '')}
        </button>
        {(suspended || !!queued || !!counts?.running) && (
          <button
            className="soft"
            onClick={() => (vision ? vision.change(suspended ? 'resume' : 'pause') : ocr.suspend(!suspended))}
          >
            {suspended ? <Play size={15} /> : <Pause size={15} />}
            {vision ? (suspended ? '继续索引' : '暂停索引') : suspended ? '恢复识别' : '全部暂停'}
          </button>
        )}
        {!!vision && !!counts?.failed && (
          <button className="textBtn" onClick={() => vision.change('retry')}>
            重试失败项
          </button>
        )}
        <small>
          排队 {queued} · 处理中 {counts?.running ?? 0} · 暂停 {counts?.paused ?? 0} · 失败{' '}
          {counts?.failed ?? 0}
        </small>
      </div>
      <small role="status">
        {vision?.error ||
          message ||
          (vision
            ? vision.status?.online
              ? '只加入尚未建立索引的照片。'
              : '推理服务离线，恢复后请继续索引。'
            : upgrade
              ? '有新文字后才替换原结果。'
              : '只加入未识别的项目，已完成、已暂停和失败的任务不会重复加入。')}
      </small>
    </div>
  )
}
