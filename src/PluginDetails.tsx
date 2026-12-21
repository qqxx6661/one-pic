import { useEffect, useState, type ReactNode } from 'react'
import { ScanText, Images, Film, Copy, ChevronDown, ChevronRight, type LucideIcon } from 'lucide-react'
import { operation } from './operations'
import { time, type Media } from './library'
import { OcrActions, type Ocr } from './Ocr'
import { Poster } from './Previews'
import './insights.css'

const states = {
  pending: '未入队',
  queued: '排队中',
  running: '处理中',
  paused: '已暂停',
  failed: '处理失败',
  complete: '已完成',
}
type State = keyof typeof states
type Results<T> = { state: State; entries: T[]; next: number | null }
export type Insights = {
  text?: Results<{
    atMs: number
    lastMs: number
    stepMs: number
    text: string
    confidence: number
    preview?: string
  }>
  vision?: Results<{ atMs: number; labels: string[] }>
  related?: Results<{ item: Media; exact: boolean }>
}

function Block({
  icon: Icon,
  title,
  state,
  children,
}: {
  icon: LucideIcon
  title: string
  state: State
  children: ReactNode
}) {
  return (
    <details className="pluginResult" open>
      <summary>
        <Icon size={17} />
        <strong>{title}</strong>
        <small className={state}>{states[state]}</small>
        <ChevronDown size={15} />
      </summary>
      {children}
    </details>
  )
}

type Props = {
  item: Media
  ocr: Ocr
  pos: number
  jump: (at: number) => void
  related: (m: Media) => void
  compare?: (exact: boolean) => void
  enabled: boolean
}
type Cursor = 'textAfter' | 'frameAfter' | 'offset'
export function PluginDetails({ item, ocr, pos, jump, related, compare, enabled }: Props) {
  const [pages, setPages] = useState<Record<Cursor, number[]>>({ textAfter: [], frameAfter: [], offset: [] })
  const [data, setData] = useState<Insights>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const { status } = ocr
  const job = status?.jobs.find((j) => j.id === item.id)
  const request = JSON.stringify({
    id: item.id,
    version: item.version,
    textAfter: pages.textAfter.at(-1),
    frameAfter: pages.frameAfter.at(-1),
    offset: pages.offset.at(-1),
  })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    async function load() {
      try {
        const res = await operation('media/insights', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request,
          signal,
        })
        if (res.status === 404) throw Error('missing')
        if (!res.ok) throw Error()
        const result: Insights = await res.json()
        if (signal.aborted) return
        setData(result)
        setError('')
        if (Object.values(result).some((r) => r.state === 'running' || r.state === 'queued'))
          timer = window.setTimeout(load, 5000)
      } catch (e) {
        if (signal.aborted) return
        setData(undefined)
        setError(
          e instanceof Error && e.message === 'missing'
            ? '文件已变更或不可见，请返回图库刷新。'
            : '暂时无法读取插件结果。',
        )
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [request, retry, job?.state, status?.engine, status?.suspended])
  if (error)
    return (
      <p role="alert">
        {error}
        <button className="textBtn" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </p>
    )
  if (!data) return <p role="status">正在读取插件结果…</p>
  const { text, vision, related: matches } = data
  function pager(name: Cursor, next: number | null) {
    const history = pages[name]
    if (!history.length && next === null) return null
    return (
      <div className="resultPager">
        <button
          disabled={!history.length}
          onClick={() => setPages({ ...pages, [name]: history.slice(0, -1) })}
        >
          上一页
        </button>
        第 {history.length + 1} 页
        <button
          disabled={next === null}
          onClick={() => next !== null && setPages({ ...pages, [name]: history.concat(next) })}
        >
          下一页
        </button>
      </div>
    )
  }
  const now = pos * 1000
  return (
    <div className="pluginResults">
      {text && enabled && (
        <Block icon={ScanText} title="画面文字" state={text.state}>
          {text.state === 'complete' && !text.entries.length && <p>未识别到文字</p>}
          {text.entries.map((hit) =>
            item.video ? (
              <button
                key={hit.atMs}
                className="resultTime"
                aria-current={now >= hit.atMs && now < hit.lastMs + hit.stepMs}
                onClick={() => jump(hit.atMs / 1000)}
              >
                {hit.preview && <img loading="lazy" src={hit.preview} alt="" />}
                <span>
                  {hit.text}
                  <small>
                    {time(hit.atMs / 1000)}
                    {hit.lastMs > hit.atMs && ' – ' + time(hit.lastMs / 1000)}
                    {hit.confidence < 0.85 && ' · 建议核对原画面'}
                  </small>
                </span>
              </button>
            ) : (
              <div key={hit.atMs} className="readText">
                {hit.text}
                {hit.confidence < 0.85 && <small>置信度较低，建议核对原图</small>}
              </div>
            ),
          )}
          {pager('textAfter', text.next)}
          {ocr.problem && <p>{ocr.problem}</p>}
          {status?.engine && !status.reader && (
            <details className="resultActions">
              <summary>识别操作</summary>
              <OcrActions ocr={ocr} item={item} job={job} enabled={enabled} />
            </details>
          )}
        </Block>
      )}
      {vision && (
        <Block
          icon={item.video ? Film : Images}
          title={item.video ? '视频画面检索' : '照片画面检索'}
          state={vision.state}
        >
          {!!vision.entries.length && <p>候选标签{item.video ? ' · 点击跳转到对应画面' : ''}</p>}
          {vision.entries.map((frame) => {
            const tags = frame.labels.length ? (
              <span className="resultTags">
                {frame.labels.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </span>
            ) : (
              <span className="noLabel">暂无可靠匹配</span>
            )
            return item.video ? (
              <button
                key={frame.atMs}
                className="resultTime"
                aria-current={now >= frame.atMs && now < frame.atMs + 5000}
                onClick={() => jump(frame.atMs / 1000)}
              >
                <time>{time(frame.atMs / 1000)}</time>
                {tags}
              </button>
            ) : (
              <div key={frame.atMs}>{tags}</div>
            )
          })}
          {pager('frameAfter', vision.next)}
        </Block>
      )}
      {matches && (
        <Block icon={Copy} title="重复与相似照片" state={matches.state}>
          {matches.state === 'complete' && !matches.entries.length && <p>在已处理的照片中未找到相似项</p>}
          {matches.entries.map(({ item: m, exact }) => (
            <button className="resultTime" key={m.id} onClick={() => related(m)}>
              {m.poster && (m.origin === 'sample' || (m.poster !== m.url && m.poster !== m.display)) ? (
                <Poster url={m.poster} />
              ) : (
                <Images size={21} />
              )}
              <span>
                {m.title}
                <small>
                  {exact ? '完全重复' : '画面相似'} · {m.date}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
          {pager('offset', matches.next)}
          {compare && matches.entries.length > 0 && (
            <button className="textBtn openCompare" onClick={() => compare(matches.entries[0].exact)}>
              前往本组查重
              <ChevronRight size={15} />
            </button>
          )}
        </Block>
      )}
    </div>
  )
}
